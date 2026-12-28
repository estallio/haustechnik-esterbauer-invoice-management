// Assistant tab of the context pane: chat with streaming, tool activity, questions and approval cards, suggestion chips,
// composer and a live status line while it works. Changes run directly as the signed-in user (highlighted, undoable);
// only issuing and deleting need a card. Chats are stored per user after every turn („Verlauf“); after a reload the
// latest chat of the last 24 hours opens again.
import { useChat } from '@ai-sdk/react'
import { isToolUIPart } from 'ai'
import type { UIMessage } from 'ai'
import { History, Plus, Volume2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { useMe } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { selectActiveTab, useWorkspace } from '@/workspace/store'
import './assistant.css'
import { chatErrorText, openStoredChat, resetChat, sessionFor } from './chat'
import type { ChatNotice, ChatSession } from './chat'
import { ChatHistory } from './ChatHistory'
import { useConversation } from './conversation'
import { useOpenAIConversation } from './openaiConversation'
import { Composer } from './Composer'
import { chatStore, chatTitle } from './history'
import { LiveStatus, MessageView, activityLabel, useRunClock } from './Messages'
import { isAwaiting, pending, usePending } from './pending'
import { speaker, useSpeakAnswers, useSpeaking, useSpokenAnswers } from './speech'
import { suggestionsFor } from './suggestions'
import { useVoiceProvider } from './voiceProvider'

/** Users whose latest chat was already looked for in this page load (reopen only once, not after „Neuer Chat“). */
const restoreTried = new Set<string>()
const RESTORE_WITHIN_MS = 24 * 60 * 60 * 1000
/** Render at most this often while text streams in. */
const THROTTLE_MS = 50

/** Text (or the input of a tool) is flowing in; its beginning is on screen already. */
function isFlowing(message: UIMessage | undefined): boolean {
  const last = message?.role === 'assistant' ? message.parts.at(-1) : undefined
  if (!last) return false
  if (last.type === 'text') return last.state === 'streaming' && last.text !== ''
  return isToolUIPart(last) && last.state === 'input-streaming'
}

const NOTICES: Record<ChatNotice, { text: string; button: string }> = {
  limit: { text: 'Der Assistent hat viele Schritte hintereinander gemacht und hält hier an. Soll er weitermachen?', button: 'Weitermachen' },
  empty: { text: 'Der Assistent hat aufgehört, ohne zu antworten.', button: 'Erneut versuchen' },
}

export function AssistantPanel() {
  const me = useMe()
  const userId = me.data?.id ?? 'anonymous'
  const [version, setVersion] = useState(0)
  const [showHistory, setShowHistory] = useState(false)
  // `version` re-reads the (possibly new) session after „Neuer Chat“ / opening a stored chat.
  const session: ChatSession = (void version, sessionFor(userId))
  // Throttled only once something of the answer is visible: the first words and every new step show immediately.
  const throttle = isFlowing(session.chat.messages.at(-1)) ? THROTTLE_MS : undefined
  const { messages, status, error, sendMessage, stop, clearError } = useChat({ chat: session.chat, throttle })
  const notice = useStore(session.notice, (s) => s.notice)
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
  // „Vorlesen“: new answers are read aloud while they stream in.
  const speakAnswers = useSpeakAnswers()
  const speaking = useSpeaking()
  // „Gespräch“: hands-free; sends what was said, reads the answer, listens again.
  // Mistral chain by default; OpenAI Realtime (speaks itself) for comparison when the server has a key.
  const { provider } = useVoiceProvider()
  const mistralConversation = useConversation({ onSend: (text) => send(text), working, speaking })
  const openaiConversation = useOpenAIConversation({ chat: session.chat, variant: provider === 'openai-mini' ? 'mini' : 'full', onMessages: session.addedByVoice })
  const openaiTalking = openaiConversation.phase !== 'off'
  const conversation = openaiTalking || (provider !== 'mistral' && mistralConversation.phase === 'off') ? openaiConversation : mistralConversation
  const talking = conversation.phase !== 'off'
  useSpokenAnswers(session.chatId, messages, (speakAnswers || talking) && !openaiTalking)

  const switchTo = (next: () => void) => {
    speaker.stop()
    next()
    pinned.current = true
    setShowHistory(false)
    setVersion((v) => v + 1)
  }

  const openChat = async (id: string) => {
    const store = chatStore()
    if (!store) return
    if (id === session.chatId) return setShowHistory(false)
    try {
      const stored = await store.get(id)
      switchTo(() => openStoredChat(userId, stored))
    } catch {
      // stays on the list
    }
  }

  // After a reload: reopen the latest chat of the last 24 hours (once per page load and user).
  useEffect(() => {
    const store = chatStore()
    if (!me.data || !store || restoreTried.has(userId)) return
    restoreTried.add(userId)
    if (sessionFor(userId).chat.messages.length > 0) return
    void (async () => {
      try {
        const [latest] = await store.list()
        if (!latest || Date.now() - Date.parse(latest.updatedAt) > RESTORE_WITHIN_MS) return
        const stored = await store.get(latest.id)
        // The user may have started meanwhile: never replace a chat that has begun.
        if (sessionFor(userId).chat.messages.length > 0) return
        switchTo(() => openStoredChat(userId, stored))
      } catch {
        // no stored chat or API not reachable: start empty
      }
    })()
  }, [me.data, userId])

  // Save after every finished turn (also while a question waits for the answer).
  const saved = useRef('')
  useEffect(() => {
    const store = chatStore()
    if (!store || busy || messages.length === 0) return
    const last = messages.at(-1)!
    const signature = `${session.chatId}:${messages.length}:${last.id}:${JSON.stringify(last.parts).length}`
    if (signature === saved.current) return
    const timer = setTimeout(() => {
      saved.current = signature
      store.save(session.chatId, chatTitle(messages), messages).catch(() => {
        saved.current = '' // try again after the next turn
      })
    }, 600)
    return () => clearTimeout(timer)
  }, [busy, messages, session.chatId])

  // Keep the newest content in view unless the user scrolled up.
  useEffect(() => {
    const el = bodyRef.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [messages, status, version])

  const send = (text: string) => {
    pinned.current = true
    clearError()
    setShowHistory(false)
    // A new message ends the old read-out; the gesture allows sound for the next answer.
    speaker.stop()
    speaker.unlock()
    // An open question or card takes the text as its answer / change request; the run then continues by itself.
    // (After a conversation with OpenAI nothing continues here: the text is a normal message as well.)
    if (pending.routeText(text) && (openaiTalking || !session.isAfterVoice())) return
    void sendMessage({ text })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 flex-none items-center gap-1 border-b border-line px-4">
        <span className="tag ai" title="Antworten kommen von einem KI-Modell und können Fehler enthalten.">
          KI-Assistent
        </span>
        <span className="flex-1" />
        {chatStore() && (
          <Button variant={showHistory ? 'secondary' : 'ghost'} size="sm" aria-pressed={showHistory} onClick={() => setShowHistory((v) => !v)}>
            <History aria-hidden="true" />
            Verlauf
          </Button>
        )}
        <Button variant="ghost" size="sm" disabled={messages.length === 0 && !busy} onClick={() => switchTo(() => resetChat(userId))}>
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
        {showHistory ? (
          <ChatHistory
            currentId={session.chatId}
            onOpen={(id) => void openChat(id)}
            onDeleted={(id) => {
              if (id === session.chatId) switchTo(() => resetChat(userId))
            }}
          />
        ) : (
          <>
            {messages.length === 0 ? (
              <>
                <div className="h text-[16px]">Fragen, sprechen oder Auftrag geben</div>
                <div className="say leading-relaxed">
                  Ich suche Belege, Kunden und Artikel, öffne Seiten und Tabs und lege mit dir Kunden, Angebote und Rechnungen an –
                  Schritt für Schritt. Änderungen siehst du sofort im Kunden oder Beleg und kannst sie rückgängig machen; nur
                  Ausstellen und Löschen bestätigst du.
                </div>
              </>
            ) : (
              messages.map((m, i) => <MessageView key={m.id} message={m} streaming={busy && i === messages.length - 1} />)
            )}
            {working && !awaiting && runStart !== null && <LiveStatus label={activityLabel(lastMessage)} startedAt={runStart} />}
            {(error || (notice && !busy)) && (
              <div className="as-err" role="alert">
                <span className="flex-1">{error ? chatErrorText(error) : NOTICES[notice!].text}</span>
                {/* While a question or an action is open, its result continues the run. */}
                {!toolsRunning && (
                  <Button size="sm" onClick={() => void session.retry()}>
                    {error ? 'Erneut versuchen' : NOTICES[notice!].button}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <div className="flex flex-none flex-col gap-2 px-3 pb-1">
        {messages.length === 0 && !showHistory && (
          <div className="flex flex-wrap gap-1.5">
            {suggestionsFor(page).map((s) => (
              <button key={s} type="button" className="pill h-auto border-solid py-1 text-left whitespace-normal" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
      {speaking && !talking && (
        <div className="as-speaking" role="status">
          <Volume2 className="size-3.5" aria-hidden="true" />
          <span className="flex-1">Liest vor …</span>
          <button type="button" onClick={() => speaker.stop()}>
            Stopp
          </button>
        </div>
      )}
      <Composer conversation={conversation} busy={busy} awaiting={awaiting} onSend={send} onStop={() => void stop()} focusKey={version} />
    </div>
  )
}
