// Live speech-to-text: WebSocket `/agent/transcribe/realtime`. The browser streams microphone audio (binary frames,
// PCM 16-bit little endian, 16 kHz, mono) and gets the text word by word while speaking; `{"type":"end"}` finishes.
// The agent relays to Mistral Voxtral Realtime (EU endpoint, key stays on the server). Audio and text are never stored
// or logged.
//
// Browser → agent: binary PCM frames, text `{"type":"end"}`. `?turns=1`: Voxtral's end-of-turn detection (conversation mode).
// Agent → browser: `{"type":"ready"}`, `{"type":"delta","text"}`, `{"type":"done","text"}`, `{"type":"error","message"}`,
// with `turns=1` also `{"type":"turn","event":"start"|"eager_end"|"resume"|"end"}`.
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import type { RawData } from 'ws'
import { AuthError, authenticate } from './auth.ts'
import type { AgentConfig } from './config.ts'
import { MAX_AUDIO_SECONDS, MOCK_TRANSCRIPT } from './transcribe.ts'

export const REALTIME_PATH = '/agent/transcribe/realtime'
export const SAMPLE_RATE = 16_000
/** Upper limit of one session's audio (same as a batch recording). */
export const MAX_REALTIME_BYTES = SAMPLE_RATE * 2 * MAX_AUDIO_SECONDS
const MAX_FRAME_BYTES = 64 * 1024
/** Delay Voxtral may wait for more context per word (multiples of 80 ms); 240 ms: live enough, same text as 480. */
const STREAMING_DELAY_MS = 240
/**
 * Trade terms the model otherwise mishears (e.g. „Viega“ → „Vega“). Tested on German speech and on noise (no invented
 * text). Batch transcription stays without bias (it produced nonsense there).
 */
export const DOMAIN_TERMS = [
  'Viega',
  'Pressfitting',
  'Geberit',
  'Grohe',
  'Hansgrohe',
  'Vaillant',
  'Viessmann',
  'Buderus',
  'Rehau',
  'Uponor',
  'Danfoss',
  'Oventrop',
  'Kermi',
  'Zehnder',
  'Laufen',
  'Duravit',
  'Villeroy & Boch',
]

export interface RealtimeDeps {
  config: AgentConfig
  fetchImpl?: typeof fetch
  /** Tests: URL of a fake Mistral realtime endpoint. */
  upstreamUrl?: string
}

/**
 * End-of-turn detection for the conversation mode: Voxtral scores whether the speaker is still in a meaningful segment;
 * a turn ends after at least 500 ms pause once the score falls, at the latest after 2.5 s pause.
 */
export const TURN_DETECTION = { start_threshold: 0.5, eager_end_threshold: 0.5, end_threshold: 0.33, min_silence_ms: 500, end_timeout_ms: 2500 }
const TURN_EVENTS = new Set(['start', 'eager_end', 'resume', 'end'])

type ToClient =
  | { type: 'turn'; event: string }
  | { type: 'ready' } | { type: 'delta'; text: string } | { type: 'done'; text: string } | { type: 'error'; message: string }

const MESSAGES = {
  upstream: 'Die Spracherkennung ist gerade nicht erreichbar. Bitte versuche es noch einmal oder tippe den Text.',
  tooLong: 'Die Aufnahme ist zu lang (höchstens 2 Minuten).',
  protocol: 'Ungültige Daten von der Aufnahme.',
}

export function realtimeUrl(config: AgentConfig): string {
  const base = config.mistralBaseUrl.replace(/^http/, 'ws').replace(/\/+$/, '')
  return `${base}/audio/transcriptions/realtime?model=${encodeURIComponent(config.realtimeModel)}`
}

/** Same origin (or an allowed one): a browser sends the cookie with cross-site WebSocket requests, CORS does not apply. */
function originAllowed(request: IncomingMessage, allowed: string[]): boolean {
  const origin = request.headers.origin
  if (!origin) return true // not a browser (curl, tests); the session cookie is still required
  if (allowed.includes(origin)) return true
  const host = (request.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() || request.headers.host
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function headersOf(request: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string') headers.set(name, value)
    else if (Array.isArray(value)) headers.set(name, value.join(', '))
  }
  return headers
}

function reject(socket: Duplex, status: number, text: string) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}

/** Adds the realtime endpoint to the agent's HTTP server (upgrade requests on REALTIME_PATH). */
export function attachRealtime(server: Server, deps: RealtimeDeps): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES })
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (request.url ?? '').split('?')[0]
    // A reset while the sign-in is checked would otherwise be an uncaught error and end the process.
    socket.on('error', () => socket.destroy())
    if (path !== REALTIME_PATH) return socket.destroy()
    if (!originAllowed(request, deps.config.allowedOrigins)) return reject(socket, 403, 'Forbidden')
    authenticate(deps.config.apiUrl, headersOf(request), deps.fetchImpl).then(
      () => {
        const turns = new URLSearchParams((request.url ?? '').split('?')[1] ?? '').get('turns') === '1'
        wss.handleUpgrade(request, socket, head, (client) => session(client, deps, turns))
      },
      (error: unknown) => reject(socket, error instanceof AuthError && error.status === 401 ? 401 : 502, error instanceof AuthError && error.status === 401 ? 'Unauthorized' : 'Bad Gateway'),
    )
  })
  return wss
}

function session(client: WebSocket, deps: RealtimeDeps, turns: boolean) {
  // Protocol errors of the browser side (e.g. a frame over the limit): `ws` closes the socket, `close` cleans up.
  client.on('error', () => client.terminate())
  const send = (message: ToClient) => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message))
  }
  const fail = (message: string) => {
    send({ type: 'error', message })
    client.close(1011)
  }
  let bytes = 0
  let ended = false

  // Test mode without a key: the fixed sentence, word by word, when the recording ends.
  if (!deps.config.mistralApiKey && !deps.upstreamUrl) {
    send({ type: 'ready' })
    client.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary || ended) return
      ended = true
      const words = MOCK_TRANSCRIPT.split(' ')
      words.forEach((w, i) => send({ type: 'delta', text: i === 0 ? w : ` ${w}` }))
      send({ type: 'done', text: MOCK_TRANSCRIPT })
      client.close(1000)
    })
    return
  }

  const upstream = new WebSocket(deps.upstreamUrl ?? realtimeUrl(deps.config), {
    headers: deps.config.mistralApiKey ? { authorization: `Bearer ${deps.config.mistralApiKey}` } : {},
    handshakeTimeout: 10_000,
  })
  // Audio that arrives before Mistral's socket is open (the handshake takes 0.2–2.5 s) is kept and sent afterwards.
  const queued: string[] = []
  let upstreamReady = false
  const toUpstream = (message: object) => {
    const text = JSON.stringify(message)
    if (upstreamReady) upstream.send(text)
    else queued.push(text)
  }

  upstream.on('open', () => {
    upstream.send(
      JSON.stringify({
        type: 'session.update',
        session: {
          audio_format: { encoding: 'pcm_s16le', sample_rate: SAMPLE_RATE },
          target_streaming_delay_ms: STREAMING_DELAY_MS,
          language: 'de',
          context_bias: DOMAIN_TERMS,
          ...(turns ? { turn_detection: TURN_DETECTION } : {}),
        },
      }),
    )
    upstreamReady = true
    for (const text of queued.splice(0)) upstream.send(text)
    send({ type: 'ready' })
  })
  upstream.on('message', (data: RawData) => {
    let event: { type?: string; text?: unknown; error?: { code?: unknown } }
    try {
      event = JSON.parse(data.toString()) as typeof event
    } catch {
      return
    }
    if (event.type === 'transcription.text.delta' && typeof event.text === 'string') send({ type: 'delta', text: event.text })
    else if (turns && event.type?.startsWith('turn.') && TURN_EVENTS.has(event.type.slice(5))) send({ type: 'turn', event: event.type.slice(5) })
    else if (event.type === 'transcription.done') {
      send({ type: 'done', text: typeof event.text === 'string' ? event.text.trim() : '' })
      client.close(1000)
      upstream.close()
    } else if (event.type === 'error') {
      // Provider messages are not forwarded (may contain internals); only the code is logged.
      console.error('[agent] realtime transcription: provider error', event.error?.code ?? '')
      fail(MESSAGES.upstream)
      upstream.close()
    }
  })
  upstream.on('unexpected-response', (_request, response) => {
    console.error('[agent] realtime transcription: provider status', response.statusCode)
    fail(MESSAGES.upstream)
    upstream.terminate()
  })
  upstream.on('error', () => {
    console.error('[agent] realtime transcription: provider not reachable')
    fail(MESSAGES.upstream)
  })
  upstream.on('close', () => {
    if (client.readyState === WebSocket.OPEN) fail(MESSAGES.upstream)
  })

  client.on('message', (data: RawData, isBinary: boolean) => {
    if (ended) return
    if (isBinary) {
      const chunk = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
      bytes += chunk.length
      if (bytes > MAX_REALTIME_BYTES || chunk.length % 2 !== 0) return fail(bytes > MAX_REALTIME_BYTES ? MESSAGES.tooLong : MESSAGES.protocol)
      if (chunk.length > 0) toUpstream({ type: 'input_audio.append', audio: chunk.toString('base64') })
      return
    }
    let message: { type?: unknown }
    try {
      message = JSON.parse(data.toString()) as typeof message
    } catch {
      return fail(MESSAGES.protocol)
    }
    if (message.type !== 'end') return fail(MESSAGES.protocol)
    ended = true
    if (bytes === 0) {
      send({ type: 'done', text: '' })
      client.close(1000)
      upstream.close()
      return
    }
    toUpstream({ type: 'input_audio.end' })
  })
  // The user cancelled (or the tab closed): drop the session at Mistral as well.
  client.on('close', () => {
    if (upstream.readyState === WebSocket.CONNECTING || upstream.readyState === WebSocket.OPEN) upstream.terminate()
  })
}
