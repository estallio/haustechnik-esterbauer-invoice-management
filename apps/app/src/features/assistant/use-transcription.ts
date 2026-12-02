// Microphone recording for the assistant (pattern: s4e-platform use-transcription): MediaRecorder + AnalyserNode for the
// waveform; the recording goes to POST /agent/transcribe and comes back as text. The audio only exists in memory.
import { useCallback, useEffect, useRef, useState } from 'react'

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

export function useTranscription(transcribe: Transcribe, onText: (text: string) => void) {
  const [status, setStatus] = useState<TranscriptionStatus>('idle')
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

  useEffect(
    () => () => {
      requestRef.current?.abort()
      requestRef.current = null
      cleanup()
    },
    [cleanup],
  )

  const cancel = useCallback(() => {
    requestRef.current?.abort()
    requestRef.current = null
    cleanup()
    setError(null)
    setStatus('idle')
    setElapsed(0)
  }, [cleanup])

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
    setStatus('starting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      // The permission may arrive after the panel closed or the recording was cancelled.
      if (request.signal.aborted) {
        for (const track of stream.getTracks()) track.stop()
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
      } catch {
        // The waveform is optional; recording works without an analyser.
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
        cleanup()
        if (request.signal.aborted) return
        if (blob.size === 0 || seconds * 1000 < MIN_RECORDING_MS) {
          requestRef.current = null
          setStatus('idle')
          setElapsed(0)
          return
        }
        setStatus('transcribing')
        try {
          const text = await transcribeRef.current(blob, request.signal, seconds)
          if (request.signal.aborted) return
          if (text.trim()) onTextRef.current(text.trim())
          requestRef.current = null
          setStatus('idle')
        } catch (caught) {
          if (request.signal.aborted) return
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
      const name = caught instanceof DOMException ? caught.name : ''
      fail(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no-device' : 'failed')
    }
  }, [cleanup, fail, stop])

  return { status, error, errorDetail, elapsed, start, stop, cancel, analyserRef }
}
