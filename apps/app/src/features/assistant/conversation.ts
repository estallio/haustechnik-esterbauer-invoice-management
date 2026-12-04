// Conversation mode („Gespräch“): hands-free talk with the assistant. The mic stays open; Voxtral Realtime shows the words
// live and notices the end of a turn (semantic pause detection), the text is sent by itself, the answer is read aloud
// sentence by sentence, then it listens again. Speaking into the read-out interrupts it (barge-in). Ends with the button,
// Escape, „Gespräch beenden“ / „Ende“, or after 30 s without speech.
import { useCallback, useEffect, useRef, useState } from 'react'
import { MicCapture, RealtimeTranscription, isRealtimeSupported } from './realtime'
import type { TurnEvent } from './realtime'
import { speaker } from './speech'

export type ConversationPhase = 'off' | 'starting' | 'listening' | 'thinking' | 'speaking'

/** Quiet time after which the conversation ends by itself. */
export const IDLE_MS = 30_000
/** After the end of a turn the last words still arrive (streaming delay 240 ms). */
const TAIL_MS = 400
/** The assistant counts as done when neither working nor speaking for this long (pieces may follow each other). */
const SETTLE_MS = 500
/** Nothing to hear yet after this long (the model sometimes needs 5–13 s): „Einen Moment.“, once per turn. */
export const FILLER_MS = 2500

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)

/** Words of what the mic heard that the read-out did not say (echo that the echo cancellation let through). */
export function ownWords(heard: string, spoken: string): number {
  const said = new Set(words(spoken))
  return words(heard).filter((w) => !said.has(w)).length
}

/** The heard text without the leading words that were the read-out's own echo. */
export function withoutEcho(heard: string, spoken: string): string {
  if (!spoken) return heard.trim()
  const said = new Set(words(spoken))
  const parts = heard.trim().split(/\s+/)
  let i = 0
  while (i < parts.length && said.has(words(parts[i]!)[0] ?? '')) i++
  return parts.slice(i).join(' ')
}

const END_PHRASES = /^(gespräch beenden|beende das gespräch|ende|stopp,? ende|danke,? das war['’]?s|tschüss)[.!]?$/i

export function isEndPhrase(text: string): boolean {
  return END_PHRASES.test(text.trim())
}

export function isConversationSupported(): boolean {
  return isRealtimeSupported() && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

export function useConversation({ onSend, working, speaking }: { onSend: (text: string) => void; working: boolean; speaking: boolean }) {
  const [phase, setPhase] = useState<ConversationPhase>('off')
  const [partial, setPartial] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const phaseRef = useRef<ConversationPhase>('off')
  const mic = useRef<MicCapture | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const live = useRef<RealtimeTranscription | null>(null)
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Said while the assistant was still working (after interrupting): sent once it is done. */
  const waiting = useRef<string | null>(null)
  const fillerDone = useRef(false)
  const workingRef = useRef(working)
  workingRef.current = working
  const onSendRef = useRef(onSend)
  onSendRef.current = onSend

  const go = (next: ConversationPhase) => {
    phaseRef.current = next
    setPhase(next)
  }

  const closeLive = () => {
    mic.current?.listen(null)
    live.current?.cancel()
    live.current = null
    setPartial('')
  }

  const stop = useCallback((message: string | null = null) => {
    waiting.current = null
    if (idle.current) clearTimeout(idle.current)
    idle.current = null
    closeLive()
    mic.current?.stop()
    mic.current = null
    analyserRef.current = null
    speaker.stop()
    setNotice(message)
    go('off')
  }, [])

  const armIdle = () => {
    if (idle.current) clearTimeout(idle.current)
    idle.current = setTimeout(() => stop('Gespräch beendet – 30 Sekunden lang nichts gehört.'), IDLE_MS)
  }

  /** Opens a listening socket on the open mic (also while the answer is read, for interrupting). */
  const listen = () => {
    if (live.current || !mic.current) return
    let bargedIn = false
    let turnTimer: ReturnType<typeof setTimeout> | null = null
    const session = new RealtimeTranscription(
      (text) => {
        if (live.current !== session) return
        if (phaseRef.current === 'speaking') {
          // Only real words of the user interrupt; the read-out's own echo does not.
          if (!bargedIn && ownWords(text, speaker.recentText) >= 2) {
            bargedIn = true
            speaker.stop()
            go('listening')
          } else return
        }
        setPartial(withoutEcho(text, speaker.recentText))
        // Still talking: the 30 s only count from the last word heard.
        if (phaseRef.current === 'listening') armIdle()
      },
      undefined,
      {
        onTurn: (event: TurnEvent) => {
          if (live.current !== session) return
          if (phaseRef.current === 'listening') armIdle()
          if (event === 'resume' && turnTimer) {
            clearTimeout(turnTimer)
            turnTimer = null
          }
          if (event !== 'end') return
          // A turn that was only the echo of the read-out: start over with a clean transcript.
          if (phaseRef.current === 'speaking') {
            closeLive()
            listen()
            return
          }
          turnTimer = setTimeout(() => {
            if (live.current !== session) return
            const text = withoutEcho(session.current, speaker.recentText)
            closeLive()
            if (!text) return listen()
            if (isEndPhrase(text)) return stop('Gespräch beendet.')
            if (idle.current) clearTimeout(idle.current)
            go('thinking')
            fillerDone.current = false
            if (workingRef.current) waiting.current = text
            else onSendRef.current(text)
          }, TAIL_MS)
        },
      },
    )
    live.current = session
    mic.current.listen((pcm) => session.push(pcm))
  }

  const start = useCallback(async () => {
    if (phaseRef.current !== 'off') return
    setNotice(null)
    go('starting')
    speaker.stop()
    speaker.unlock()
    const capture = new MicCapture()
    try {
      await capture.start()
    } catch (caught) {
      capture.stop()
      const name = caught instanceof DOMException ? caught.name : ''
      setNotice(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Der Zugriff auf das Mikrofon ist blockiert. Erlaube ihn in den Einstellungen des Browsers bzw. des Systems.'
          : 'Das Mikrofon konnte nicht gestartet werden.',
      )
      return go('off')
    }
    // Ended (Esc, button) while the browser asked for the mic.
    if ((phaseRef.current as ConversationPhase) !== 'starting') return capture.stop()
    mic.current = capture
    analyserRef.current = capture.analyser
    go('listening')
    armIdle()
    listen()
    // `listen`/`armIdle` only use refs and stable callbacks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop])

  // The answer is being read: listen along (interrupting); done reading and working: listen for the next turn.
  useEffect(() => {
    const p = phaseRef.current
    if (p === 'off' || p === 'starting' || p === 'listening') return undefined
    if (speaking && p === 'thinking') {
      go('speaking')
      listen()
      return undefined
    }
    // Done reading a piece (e.g. „Einen Moment.“) while the model still works: thinking again.
    if (p === 'speaking' && !speaking && working) {
      go('thinking')
      return undefined
    }
    if (working || speaking) return undefined
    if (waiting.current && p === 'thinking') {
      const text = waiting.current
      waiting.current = null
      onSendRef.current(text)
      return undefined
    }
    const timer = setTimeout(() => {
      if (phaseRef.current !== 'thinking' && phaseRef.current !== 'speaking') return
      go('listening')
      armIdle()
      listen()
    }, SETTLE_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [working, speaking, phase])

  // Long silence after the user spoke: say that something is happening.
  useEffect(() => {
    if (phase !== 'thinking' || fillerDone.current) return undefined
    const timer = setTimeout(() => {
      if (phaseRef.current !== 'thinking' || fillerDone.current) return
      fillerDone.current = true
      speaker.say('Einen Moment.')
    }, FILLER_MS)
    return () => clearTimeout(timer)
  }, [phase])

  // A failed listening socket (network, provider): end with a hint instead of hanging.
  useEffect(() => {
    if (phase === 'off') return undefined
    const check = setInterval(() => {
      if (live.current?.failed) stop('Die Live-Spracherkennung ist nicht erreichbar – Gespräch beendet.')
    }, 500)
    return () => clearInterval(check)
  }, [phase, stop])

  // Escape ends the conversation; leaving the panel too.
  useEffect(() => {
    if (phase === 'off') return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        stop()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, stop])
  useEffect(() => () => stop(), [stop])

  return { phase, partial, notice, analyserRef, start, stop: () => stop(), clearNotice: () => setNotice(null) }
}

export type Conversation = ReturnType<typeof useConversation>
