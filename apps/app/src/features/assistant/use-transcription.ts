// Microphone recording for the assistant (pattern: s4e-platform use-transcription): MediaRecorder + AnalyserNode for the
// waveform. Live mode (default where the browser can): the mic also streams to Voxtral Realtime and the text appears
// while speaking (`partial`); the final text is there ~0.5 s after stopping. If the live socket fails, the recording
// goes to POST /agent/transcribe as before. The audio only exists in memory.
import { useCallback, useEffect, useRef, useState } from 'react'
import { RealtimeTranscription, isRealtimeSupported } from './realtime'

export type TranscriptionStatus = 'idle' | 'starting' | 'recording' | 'transcribing' | 'error'

/** Why the last attempt failed; the panel turns it into a German hint. */
export type TranscriptionError = 'denied' | 'no-device' | 'unsupported' | 'failed'

/** Turns a voice recording into text; rejects with an Error whose message is shown to the user. */
export type Transcribe = (audio: Blob, signal: AbortSignal, durationSeconds: number) => Promise<string>

export const MAX_RECORDING_SECONDS = 120
/** Shorter takes are accidental clicks; they are dropped without a request. */
const MIN_RECORDING_MS = 400

// Probed in order: Chromium/Firefox deliver WebM/Opus, Safari and older WKWebView only MP4/AAC.
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4']

/** First container the browser can record, or `undefined` to let it choose. */
export function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return undefined
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type))
}

export function isRecordingSupported(): boolean {
  return typeof MediaRecorder !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

export const transcriptionErrorText = (error: TranscriptionError | null, detail?: string): string => {
  switch (error) {
    case 'denied':
      return 'Der Zugriff auf das Mikrofon ist blockiert. Erlaube ihn in den Einstellungen des Browsers bzw. des Systems (Datenschutz → Mikrofon) und versuche es noch einmal.'
    case 'no-device':
      return 'Es wurde kein Mikrofon gefunden.'
    case 'unsupported':
      return 'Die Spracheingabe wird in diesem Browser nicht unterstützt.'
    case 'failed':
      return detail || 'Die Aufnahme konnte nicht in Text umgewandelt werden. Bitte versuche es noch einmal.'
    default:
      return ''
  }
}

export function useTranscription(transcribe: Transcribe, onText: (text: string) => void, options: { realtime?: boolean } = {}) {
  const realtime = options.realtime ?? isRealtimeSupported()
  const [status, setStatus] = useState<TranscriptionStatus>('idle')
  /** Live text of the running recording (realtime mode). */
  const [partial, setPartial] = useState('')
  const liveRef = useRef<RealtimeTranscription | null>(null)
  const [error, setError] = useState<TranscriptionError | null>(null)
  const [errorDetail, setErrorDetail] = useState<string | undefined>()
  const [elapsed, setElapsed] = useState(0)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const onTextRef = useRef(onText)
  onTextRef.current = onText
  const transcribeRef = useRef(transcribe)
  transcribeRef.current = transcribe

  const cleanup = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
    const recorder = recorderRef.current
    if (recorder) {
      recorder.ondataavailable = null
      recorder.onstop = null
      if (recorder.state !== 'inactive') recorder.stop()
    }
    for (const track of streamRef.current?.getTracks() ?? []) track.stop()
    streamRef.current = null
    recorderRef.current = null
    analyserRef.current = null
    void audioCtxRef.current?.close().catch(() => {})
    audioCtxRef.current = null
  }, [])

  const dropLive = useCallback(() => {
    liveRef.current?.cancel()
    liveRef.current = null
    setPartial('')
  }, [])

  useEffect(
    () => () => {
      requestRef.current?.abort()
      requestRef.current = null
      liveRef.current?.cancel()
      cleanup()
    },
    [cleanup],
  )

  const cancel = useCallback(() => {
    requestRef.current?.abort()
    requestRef.current = null
    dropLive()
    cleanup()
    setError(null)
    setStatus('idle')
    setElapsed(0)
  }, [cleanup, dropLive])

  const fail = useCallback((code: TranscriptionError, detail?: string) => {
    requestRef.current = null
    setError(code)
    setErrorDetail(detail)
    setStatus('error')
  }, [])

  const stop = useCallback(() => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
  }, [])

  const start = useCallback(async () => {
    if (requestRef.current) return
    if (!isRecordingSupported()) return fail('unsupported')
    const request = new AbortController()
    requestRef.current = request
    setError(null)
    setElapsed(0)
    setPartial('')
    setStatus('starting')
    // The socket handshake runs while the browser starts the microphone.
    let live: RealtimeTranscription | null = null
    if (realtime) {
      try {
        live = new RealtimeTranscription((text) => {
          if (!request.signal.aborted) setPartial(text)
        })
      } catch {
        live = null
      }
    }
    liveRef.current = live
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      // The permission may arrive after the panel closed or the recording was cancelled.
      if (request.signal.aborted) {
        for (const track of stream.getTracks()) track.stop()
        live?.cancel()
        return
      }
      streamRef.current = stream
      try {
        const audioCtx = new AudioContext()
        audioCtxRef.current = audioCtx
        const source = audioCtx.createMediaStreamSource(stream)
        const analyser = audioCtx.createAnalyser()
        analyser.fftSize = 2048
        source.connect(analyser)
        analyserRef.current = analyser
        // A live socket that cannot get the audio is dropped; the batch upload takes over.
        live?.attach(audioCtx, source).catch(() => {
          live?.cancel()
          if (liveRef.current === live) liveRef.current = null
        })
      } catch {
        // The waveform is optional; recording works without an analyser (and then without live text).
        live?.cancel()
        liveRef.current = null
      }
      const mimeType = pickRecorderMimeType()
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      recorderRef.current = recorder
      const chunks: Blob[] = []
      const startedAt = Date.now()
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data)
      }
      recorder.onstop = async () => {
        const seconds = (Date.now() - startedAt) / 1000
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' })
        if (request.signal.aborted) return cleanup()
        if (blob.size === 0 || seconds * 1000 < MIN_RECORDING_MS) {
          cleanup()
          dropLive()
          requestRef.current = null
          setStatus('idle')
          setElapsed(0)
          return
        }
        setStatus('transcribing')
        // Live mode: the last samples still have to leave the worklet, so the audio graph stays until the text is there.
        const running = liveRef.current
        if (running && !running.failed) {
          try {
            const text = await running.finish()
            cleanup()
            if (request.signal.aborted) return
            liveRef.current = null
            setPartial('')
            if (text.trim()) onTextRef.current(text.trim())
            requestRef.current = null
            setStatus('idle')
            return
          } catch {
            if (request.signal.aborted) return cleanup()
            // falls back to the batch upload below
          }
        }
        cleanup()
        liveRef.current = null
        try {
          const text = await transcribeRef.current(blob, request.signal, seconds)
          setPartial('')
          if (request.signal.aborted) return
          if (text.trim()) onTextRef.current(text.trim())
          requestRef.current = null
          setStatus('idle')
        } catch (caught) {
          if (request.signal.aborted) return
          setPartial('')
          fail('failed', caught instanceof Error ? caught.message : undefined)
        }
      }
      recorder.start()
      setStatus('recording')
      timerRef.current = setInterval(() => {
        const seconds = Math.floor((Date.now() - startedAt) / 1000)
        setElapsed(seconds)
        if (seconds >= MAX_RECORDING_SECONDS) stop()
      }, 250)
    } catch (caught) {
      if (request.signal.aborted) return
      cleanup()
      dropLive()
      const name = caught instanceof DOMException ? caught.name : ''
      fail(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no-device' : 'failed')
    }
  }, [cleanup, dropLive, fail, realtime, stop])

  return { status, error, errorDetail, elapsed, partial, start, stop, cancel, analyserRef }
}
