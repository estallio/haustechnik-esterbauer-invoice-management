// Assistant tab of the context pane: chat with streaming, tool activity, questions and approval cards, suggestion chips,
// composer and a live status line while it works. Changes run directly as the signed-in user (highlighted, undoable);
// only issuing and deleting need a card.
import { useChat } from '@ai-sdk/react'
import { Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useMe } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { selectActiveTab, useWorkspace } from '@/workspace/store'
import './assistant.css'
import { chatFor, resetChat } from './chat'
import { Composer } from './Composer'
import { LiveStatus, MessageView, activityLabel, useRunClock } from './Messages'
import { isAwaiting, pending, usePending } from './pending'
import { suggestionsFor } from './suggestions'

export function AssistantPanel() {
  const me = useMe()
  const userId = me.data?.id ?? 'anonymous'
  const [version, setVersion] = useState(0)
  // `version` re-reads the (possibly new) chat after „Neuer Chat“.
  const chat = (void version, chatFor(userId))
  const { messages, status, error, sendMessage, stop, regenerate, clearError } = useChat({ chat })
  const page = useWorkspace((s) => selectActiveTab(s).target.page)
  const bodyRef = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const busy = status === 'submitted' || status === 'streaming'
  const awaiting = usePending(isAwaiting)
  // Working = a request is running, or a client tool (view change, action) is still executing between two requests.
  const lastMessage = messages.at(-1)
  const toolsRunning =
    lastMessage?.role === 'assistant' &&
    lastMessage.parts.some((p) => 'toolCallId' in p && (p as { state: string }).state === 'input-available')
  const working = busy || (toolsRunning && !awaiting)
  const runStart = useRunClock(working)

  // Keep the newest content in view unless the user scrolled up.
  useEffect(() => {
    const el = bodyRef.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [messages, status])

  const send = (text: string) => {
    pinned.current = true
    clearError()
    // An open question or card takes the text as its answer / change request; the run then continues by itself.
    if (pending.routeText(text)) return
    void sendMessage({ text })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 flex-none items-center gap-2 border-b border-line px-4">
        <span className="tag ai" title="Antworten kommen von einem KI-Modell und können Fehler enthalten.">
          KI-Assistent
        </span>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          disabled={messages.length === 0 && !busy}
          onClick={() => {
            resetChat(userId)
            setVersion((v) => v + 1)
          }}
        >
          <Plus aria-hidden="true" />
          Neuer Chat
        </Button>
      </div>
      <div
        ref={bodyRef}
        className="as-body"
        role="log"
        aria-live="polite"
        aria-label="Chatverlauf"
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }}
      >
        {messages.length === 0 ? (
          <>
            <div className="h text-[16px]">Fragen, sprechen oder Auftrag geben</div>
            <div className="say leading-relaxed">
              Ich suche Belege, Kunden und Artikel, öffne Seiten und Tabs und lege mit dir Kunden, Angebote und Rechnungen an – Schritt für
              Schritt. Änderungen siehst du sofort im Kunden oder Beleg und kannst sie rückgängig machen; nur Ausstellen und Löschen bestätigst du.
            </div>
          </>
        ) : (
          messages.map((m, i) => <MessageView key={m.id} message={m} streaming={busy && i === messages.length - 1} />)
        )}
        {working && !awaiting && runStart !== null && <LiveStatus label={activityLabel(lastMessage)} startedAt={runStart} />}
        {error && (
          <div className="as-err" role="alert">
            <span className="flex-1">{error.message.length < 200 ? error.message : 'Der Assistent ist gerade nicht erreichbar.'}</span>
            <Button size="sm" onClick={() => void regenerate()}>
              Erneut versuchen
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-none flex-col gap-2 px-3 pb-1">
        {messages.length === 0 && (
          <div className="flex flex-wrap gap-1.5">
            {suggestionsFor(page).map((s) => (
              <button key={s} type="button" className="pill h-auto border-solid py-1 text-left whitespace-normal" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
      <Composer busy={busy} awaiting={awaiting} onSend={send} onStop={() => void stop()} focusKey={version} />
    </div>
  )
}
