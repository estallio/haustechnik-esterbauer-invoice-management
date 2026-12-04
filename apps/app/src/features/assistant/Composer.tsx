// Composer (boards UA-Nummern, UA-Sprechen): textarea, Enter sends, Shift+Enter newline; microphone: click starts, click (or
// Enter) stops, Escape cancels; the transcript lands in the textarea to be corrected (optionally sent right away). With live
// speech-to-text the words appear in the textarea while speaking (read-only until the recording ends).
// While the assistant waits for an answer (question or confirmation card), the composer takes the focus and holding Space in the
// empty composer talks (like Strg+Leertaste) – with „Automatisch senden“ a spoken answer goes straight back.
import { ArrowUp, AudioLines, Check, Info, Mic, Square, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isConversationSupported } from './conversation'
import type { Conversation, ConversationPhase } from './conversation'
import { VOICE_PROVIDERS, setVoiceProvider, useVoiceProvider } from './voiceProvider'
import type { VoiceProvider } from './voiceProvider'
import { RecordingWaveform } from './RecordingWaveform'
import { setSpeakAnswers, speaker, useSpeakAnswers } from './speech'
import { transcribeAudio } from './transcribe'
import { transcriptionErrorText, useTranscription } from './use-transcription'
import type { Transcribe } from './use-transcription'
import { Choice } from '@/components/ui/choice'
import { Checkbox } from '@/components/ui/checkbox'

const AUTO_SEND_KEY = 'hte.assistant.autoSend'

function readAutoSend(): boolean {
  try {
    return localStorage.getItem(AUTO_SEND_KEY) === '1'
  } catch {
    return false
  }
}

const PHASE_TEXT: Record<Exclude<ConversationPhase, 'off'>, string> = {
  starting: 'Mikrofon wird gestartet …',
  listening: 'Ich höre zu …',
  thinking: 'Denkt nach …',
  speaking: 'Spricht – reinreden unterbricht',
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

export function Composer({
  busy,
  awaiting = false,
  onSend,
  onStop,
  focusKey,
  transcribe = transcribeAudio,
  realtime,
  conversation,
}: {
  busy: boolean
  /** The assistant waits for an answer or a confirmation: focus here, Space (empty composer) talks. */
  awaiting?: boolean
  onSend: (text: string) => void
  onStop: () => void
  focusKey?: unknown
  /** Speech-to-text (default: POST /agent/transcribe); replaceable in tests. */
  transcribe?: Transcribe
  /** Live text while speaking (default: where the browser supports it); tests switch it off. */
  realtime?: boolean
  /** Conversation mode (hands-free): shown instead of the normal controls while it runs. */
  conversation?: Conversation
}) {
  const [text, setText] = useState('')
  const [autoSend, setAutoSend] = useState(readAutoSend)
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  // Read by the transcript callback, which the hook keeps from an older render.
  const live = useRef({ text, autoSend, busy, onSend })
  live.current = { text, autoSend, busy, onSend }

  const speakAnswers = useSpeakAnswers()
  const { provider, openaiAvailable } = useVoiceProvider()
  const transcription = useTranscription(
    transcribe,
    (spoken) => {
      const { text: current, autoSend: send, busy: isBusy, onSend: submit } = live.current
      const next = current.trim() ? `${current.trimEnd()} ${spoken}` : spoken
      if (send && !isBusy) {
        setText('')
        submit(next)
        return
      }
      // Editable transcript: appended to the draft, cursor behind it.
      setText(next)
      requestAnimationFrame(() => {
        const el = ref.current
        if (!el) return
        el.focus()
        el.setSelectionRange(next.length, next.length)
      })
    },
    { realtime },
  )
  const { status, error, errorDetail, elapsed, partial, stop, cancel, analyserRef } = transcription
  // Talking interrupts a running read-out; the click also allows sound for the answer.
  const start = () => {
    speaker.stop()
    speaker.unlock()
    return transcription.start()
  }
  const recording = status === 'recording'
  const transcribing = status === 'transcribing'
  const voiceActive = status === 'starting' || recording || transcribing

  useEffect(() => {
    ref.current?.focus()
  }, [focusKey])

  // A question (or a confirmation card) arrived: ready to answer right away.
  useEffect(() => {
    if (awaiting) ref.current?.focus({ preventScroll: true })
  }, [awaiting])

  const talking = !!conversation && conversation.phase !== 'off'
  // While speaking live: the draft plus what was recognised so far (in a conversation: only what is said now).
  const showsLive = (voiceActive && partial !== '') || talking
  const shown = talking ? conversation.partial : showsLive ? (text.trim() ? `${text.trimEnd()} ${partial}` : partial) : text

  // Grow with the content (max. 160 px, see CSS); keep the newest words in view.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    if (showsLive) el.scrollTop = el.scrollHeight
  }, [shown, showsLive])

  // Escape cancels the recording or the pending transcription, wherever the focus is.
  useEffect(() => {
    if (!voiceActive) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [voiceActive, cancel])

  // Push-to-talk: hold Ctrl+Space anywhere (the panel is open), release stops. A release while the permission dialog is still
  // open (status "starting") cancels instead.
  const held = useRef(false)
  const voice = useRef({ status, start, stop, cancel })
  voice.current = { status, start, stop, cancel }
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !event.ctrlKey || event.repeat) return
      event.preventDefault()
      if (voice.current.status === 'idle' || voice.current.status === 'error') {
        held.current = true
        void voice.current.start()
      }
    }
    const release = () => {
      if (!held.current) return
      held.current = false
      if (voice.current.status === 'recording') voice.current.stop()
      else if (voice.current.status === 'starting') voice.current.cancel()
    }
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space' || event.key === 'Control') release()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', release)
    }
  }, [])

  const send = () => {
    const value = text.trim()
    if (!value || busy) return
    onSend(value)
    setText('')
  }

  const toggleAutoSend = (value: boolean) => {
    setAutoSend(value)
    try {
      localStorage.setItem(AUTO_SEND_KEY, value ? '1' : '0')
    } catch {
      // storage unavailable: the choice only lasts for this session
    }
  }

  const micLabel = recording ? 'Aufnahme beenden' : 'Spracheingabe starten'
  return (
    <>
      <div className={`as-comp${recording ? ' rec' : ''}`} aria-label={recording ? 'Spracheingabe läuft' : undefined}>
        <textarea
          ref={ref}
          rows={2}
          value={shown}
          readOnly={showsLive}
          className={showsLive ? 'as-live-text' : undefined}
          aria-label="Nachricht an den Assistenten"
          placeholder={
            talking
              ? conversation.phase === 'listening'
                ? 'Sprich einfach – ich schicke es ab, sobald du fertig bist.'
                : ''
              : transcribing
                ? 'Transkribiere …'
                : recording
                  ? 'Ich höre zu …'
                  : awaiting
                    ? 'Antworten – tippen oder Leertaste halten zum Sprechen …'
                    : 'Fragen, sprechen oder Auftrag geben …'
          }
          onChange={(e) => setText(e.target.value)}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => (composing.current = false)}
          onKeyDown={(e) => {
            // Answering by voice: hold Space in the empty composer (release stops), like Strg+Leertaste.
            if (e.key === ' ' && awaiting && !e.ctrlKey && !e.metaKey && !e.altKey && text === '' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (!e.repeat && (status === 'idle' || status === 'error')) {
                held.current = true
                void start()
              }
              return
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composing.current) {
              e.preventDefault()
              // While speaking, Enter ends the recording instead of sending a half-written draft.
              if (recording) stop()
              else send()
            }
          }}
        />
        {conversation?.notice && !talking && (
          <div className="as-note" role="status">
            <Info className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="flex-1">{conversation.notice}</span>
            <button type="button" className="as-err-x" aria-label="Hinweis schließen" onClick={conversation.clearNotice}>
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
        {error && (
          <div className="as-err" role="alert">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="flex-1">{transcriptionErrorText(error, errorDetail)}</span>
            <button type="button" className="as-err-x" aria-label="Hinweis schließen" onClick={cancel}>
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
        {talking ? (
          <div className="as-cbar" aria-label="Gespräch läuft">
            <button type="button" className="as-rb" aria-label="Gespräch beenden" onClick={conversation.stop}>
              <X className="size-3.5" aria-hidden="true" />
            </button>
            {conversation.phase === 'listening' ? (
              <RecordingWaveform analyserRef={conversation.analyserRef} active />
            ) : (
              <span className="as-vstate" role="status">
                {conversation.phase !== 'speaking' && <span className="as-spin" aria-hidden="true" />}
                {PHASE_TEXT[conversation.phase as Exclude<ConversationPhase, 'off'>]}
              </span>
            )}
            <span className="as-talk-tag">
              <AudioLines className="size-3.5" aria-hidden="true" />
              Gespräch
            </span>
          </div>
        ) : (
          <div className="as-cbar">
            {voiceActive ? (
              <button type="button" className="as-rb" aria-label="Aufnahme abbrechen" onClick={cancel}>
                <X className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
            {recording && (
              <>
                <RecordingWaveform analyserRef={analyserRef} active />
                <span className="as-timer" role="timer" aria-label="Aufnahmedauer">
                  {clock(elapsed)}
                </span>
              </>
            )}
            {status === 'starting' && <span className="as-vstate">Mikrofon wird gestartet …</span>}
            {transcribing && (
              <span className="as-vstate" role="status">
                <span className="as-spin" aria-hidden="true" />
                Transkribiere …
              </span>
            )}
            {!voiceActive && <span className="flex-1" />}
            {conversation && !voiceActive && isConversationSupported() && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button type="button" className="as-rb" aria-label="Gespräch starten" onClick={() => void conversation.start()}>
                    <AudioLines className="size-3.5" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Gespräch: freihändig sprechen, Antworten werden vorgelesen (Esc beendet)</TooltipContent>
              </Tooltip>
            )}
            {!transcribing && status !== 'starting' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={`as-rb${recording ? ' stop' : ''}`}
                    aria-label={micLabel}
                    aria-pressed={recording}
                    onClick={() => (recording ? stop() : void start())}
                  >
                    {recording ? <Check className="size-3.5" aria-hidden="true" /> : <Mic className="size-3.5" aria-hidden="true" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {recording ? (autoSend ? 'Beenden und senden' : 'Beenden und Text einfügen') : 'Spracheingabe (Strg+Leertaste halten)'}
                </TooltipContent>
              </Tooltip>
            )}
            {!voiceActive &&
              (busy ? (
                <button type="button" className="as-rb go" aria-label="Antwort stoppen" onClick={onStop}>
                  <Square className="size-3 fill-current" aria-hidden="true" />
                </button>
              ) : (
                <button type="button" className="as-rb go" aria-label="Nachricht senden" disabled={text.trim() === ''} onClick={send}>
                  <ArrowUp className="size-4" aria-hidden="true" />
                </button>
              ))}
          </div>
        )}
      </div>
      <div className="as-ptt">
        <span className="as-kb">{awaiting ? 'Leertaste' : 'Strg Leertaste'}</span>
        <span className="flex-1" title={awaiting ? 'Leertaste halten zum Antworten' : 'Strg+Leertaste halten zum Sprechen'}>
          {awaiting ? 'halten zum Antworten' : 'halten zum Sprechen'}
        </span>
        <label className="as-auto">
          <Checkbox checked={autoSend} onCheckedChange={(v) => toggleAutoSend(v === true)} />
          Automatisch senden
        </label>
        <label className="as-auto as-auto-next">
          <Checkbox checked={speakAnswers} onCheckedChange={(v) => setSpeakAnswers(v === true)} />
          Vorlesen
        </label>
        {openaiAvailable && (
          <label className="as-auto as-auto-next" title="Wer das Gespräch führt (Vergleich)">
            Gespräch:
            <Choice
              className="as-provider"
              aria-label="Gespräch führt"
              value={provider}
              disabled={talking}
              onChange={(v) => setVoiceProvider(v as VoiceProvider)}
              options={VOICE_PROVIDERS.map((p) => ({ value: p.id as string, label: p.label }))}
            />
          </label>
        )}
      </div>
    </>
  )
}
