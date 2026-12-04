// Live speech-to-text (agent WebSocket /agent/transcribe/realtime → Voxtral Realtime): an AudioWorklet turns the mic into
// PCM 16-bit / 16 kHz / mono in 100 ms pieces, the socket returns the text word by word while speaking. The batch
// upload (/agent/transcribe) stays as fallback: if the socket fails, the hook sends the recording as before.

export const REALTIME_SAMPLE_RATE = 16_000

/** Worklet: averages the input down to 16 kHz (box filter, enough for speech), posts 1600 samples (100 ms) at a time. */
const WORKLET = `
class HtePcm16 extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / ${REALTIME_SAMPLE_RATE}
    this.pos = 0; this.acc = 0; this.n = 0
    this.out = new Int16Array(1600); this.len = 0
    this.port.onmessage = () => this.post(true)
  }
  post(last) {
    const pcm = this.out.slice(0, this.len)
    this.port.postMessage({ pcm: pcm.buffer, last }, [pcm.buffer])
    this.len = 0
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.n++; this.pos++
      if (this.pos < this.ratio) continue
      this.pos -= this.ratio
      const v = Math.max(-1, Math.min(1, this.acc / this.n))
      this.out[this.len++] = v < 0 ? v * 0x8000 : v * 0x7fff
      this.acc = 0; this.n = 0
      if (this.len === this.out.length) this.post(false)
    }
    return true
  }
}
registerProcessor('hte-pcm16', HtePcm16)
`

let moduleUrl: string | null = null
const workletUrl = () => (moduleUrl ??= URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })))

export function isRealtimeSupported(): boolean {
  return typeof WebSocket !== 'undefined' && typeof AudioWorkletNode !== 'undefined' && typeof AudioContext !== 'undefined'
}

const defaultUrl = (turns: boolean) =>
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/agent/transcribe/realtime${turns ? '?turns=1' : ''}`

/** Voxtral's end-of-turn detection (conversation mode): start, probably done, went on, done. */
export type TurnEvent = 'start' | 'eager_end' | 'resume' | 'end'

type ServerMessage =
  | { type: 'turn'; event: TurnEvent }
  | { type: 'ready' } | { type: 'delta'; text: string } | { type: 'done'; text: string } | { type: 'error'; message: string }

/**
 * One live recording. Open it as early as possible (the socket handshake runs while the mic starts), `attach` the mic,
 * `finish` when the user stops (→ final text), `cancel` to drop it. `failed` tells the hook to use the batch upload.
 */
export class RealtimeTranscription {
  failed = false
  private readonly ws: WebSocket
  private queue: ArrayBuffer[] = []
  private text = ''
  private node: AudioWorkletNode | null = null
  private mute: GainNode | null = null
  private flushed: (() => void) | null = null
  private settle: { resolve: (text: string) => void; reject: (error: Error) => void } | null = null
  private finalText: string | null = null
  private error: Error | null = null

  private readonly onTurn: ((event: TurnEvent) => void) | undefined

  constructor(
    private readonly onPartial: (text: string) => void,
    url?: string,
    options: { onTurn?: (event: TurnEvent) => void } = {},
  ) {
    this.onTurn = options.onTurn
    this.ws = new WebSocket(url ?? defaultUrl(!!options.onTurn))
    this.ws.binaryType = 'arraybuffer'
    this.ws.onopen = () => {
      for (const buffer of this.queue.splice(0)) this.ws.send(buffer)
    }
    this.ws.onmessage = (event) => {
      let message: ServerMessage
      try {
        message = JSON.parse(String(event.data)) as ServerMessage
      } catch {
        return
      }
      if (message.type === 'delta') {
        this.text += message.text
        this.onPartial(this.text.trimStart())
      } else if (message.type === 'done') {
        this.finalText = (message.text || this.text).trim()
        this.settle?.resolve(this.finalText)
      } else if (message.type === 'turn') this.onTurn?.(message.event)
      else if (message.type === 'error') this.fail(message.message)
    }
    this.ws.onerror = () => this.fail()
    this.ws.onclose = () => {
      if (this.finalText === null) this.fail()
    }
  }

  private fail(message = 'Die Live-Spracherkennung ist nicht erreichbar.') {
    if (this.failed || this.finalText !== null) return
    this.failed = true
    this.error = new Error(message)
    this.settle?.reject(this.error)
    this.detach()
  }

  /** Text recognised so far. */
  get current(): string {
    return this.text.trim()
  }

  /** Audio from a shared microphone (conversation mode); `attach` does the same for a single recording. */
  push(buffer: ArrayBuffer) {
    this.send(buffer)
  }

  private send(buffer: ArrayBuffer) {
    if (this.failed || buffer.byteLength === 0) return
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(buffer)
    else if (this.ws.readyState === WebSocket.CONNECTING) this.queue.push(buffer)
  }

  /** Streams the microphone (through the hook's AudioContext) into the socket. */
  async attach(ctx: AudioContext, source: MediaStreamAudioSourceNode): Promise<void> {
    await ctx.audioWorklet.addModule(workletUrl())
    if (this.failed) return
    const node = new AudioWorkletNode(ctx, 'hte-pcm16', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
    node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; last: boolean }>) => {
      this.send(event.data.pcm)
      if (event.data.last) this.flushed?.()
    }
    source.connect(node)
    // Muted path to the output: keeps the worklet running in every browser, nothing is heard.
    const mute = ctx.createGain()
    mute.gain.value = 0
    node.connect(mute).connect(ctx.destination)
    this.node = node
    this.mute = mute
  }

  private detach() {
    this.node?.disconnect()
    this.mute?.disconnect()
    this.node = null
    this.mute = null
  }

  /** Ends the recording: sends the last samples, then waits for the final text. */
  async finish(timeoutMs = 10_000): Promise<string> {
    if (this.error) throw this.error
    if (this.node) {
      const node = this.node
      await new Promise<void>((resolve) => {
        this.flushed = resolve
        node.port.postMessage('flush')
        setTimeout(resolve, 300)
      })
    }
    this.detach()
    if (this.error) throw this.error
    const result = new Promise<string>((resolve, reject) => {
      this.settle = { resolve, reject }
      setTimeout(() => this.fail('Die Live-Spracherkennung hat nicht rechtzeitig geantwortet.'), timeoutMs)
    })
    if (this.finalText !== null) return this.finalText
    const end = JSON.stringify({ type: 'end' })
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(end)
    else this.ws.addEventListener('open', () => this.ws.send(end), { once: true })
    return result
  }

  cancel() {
    this.finalText ??= ''
    this.settle?.resolve('')
    this.detach()
    if (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN) this.ws.close()
  }
}

/**
 * The microphone for a whole conversation: one stream (echo cancellation on, so the read-out is not heard back), one
 * AudioContext, PCM 16 kHz chunks to whoever listens right now, and an analyser for the waveform.
 */
export class MicCapture {
  analyser: AnalyserNode | null = null
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private listener: ((pcm: ArrayBuffer) => void) | null = null

  async start(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    this.stream = stream
    const ctx = new AudioContext()
    this.ctx = ctx
    await ctx.audioWorklet.addModule(workletUrl())
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    source.connect(analyser)
    this.analyser = analyser
    const node = new AudioWorkletNode(ctx, 'hte-pcm16', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
    node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer }>) => {
      if (event.data.pcm.byteLength > 0) this.listener?.(event.data.pcm)
    }
    source.connect(node)
    const mute = ctx.createGain()
    mute.gain.value = 0
    node.connect(mute).connect(ctx.destination)
    this.node = node
  }

  /** Where the audio goes now (null: nowhere, the mic stays open). */
  listen(listener: ((pcm: ArrayBuffer) => void) | null) {
    this.listener = listener
  }

  stop() {
    this.listener = null
    this.node?.disconnect()
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    void this.ctx?.close().catch(() => {})
    this.node = null
    this.stream = null
    this.ctx = null
    this.analyser = null
  }
}
