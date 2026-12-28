// One chat session (AI SDK `Chat`) per user, kept outside React so switching the context tab doesn't lose the
// conversation. The server keeps the model context of the current thread (memory); the browser sends only what the
// server does not have yet (the new message, results of client tools) plus the current view – and, for a reopened chat
// or after a conversation with OpenAI, the earlier part as text (`history.ts`).
// Client tools: view tools run right away; questions (`ask_user`) and actions wait in the pending store for the user –
// their answer/outcome is the tool result, then the run continues by itself (at most MAX_CONTINUATIONS times in a row).
import { Chat } from '@ai-sdk/react'
import { CLIENT_TOOL_NAMES, isAssistantAction } from '@hte/shared'
import { DefaultChatTransport, getToolName, isToolUIPart, lastAssistantMessageIsCompleteWithToolCalls } from 'ai'
import type { UIMessage } from 'ai'
import { createStore } from 'zustand/vanilla'
import type { StoreApi } from 'zustand/vanilla'
import { buildActiveView } from './activeView'
import { historyText, restorable } from './history'
import type { StoredChat } from './history'
import { pending } from './pending'
import { isUiTool, runUiTool } from './uiTools'

/** Automatic continuations in a row without the user (typing, answering, confirming). */
export const MAX_CONTINUATIONS = 15

/** Why the run ended without an answer: too many steps in a row, or the server had nothing (more) to say. */
export type ChatNotice = 'limit' | 'empty'

export interface ChatSession {
  /** Id of the stored chat (also the server thread of a new chat). */
  chatId: string
  chat: Chat<UIMessage>
  notice: StoreApi<{ notice: ChatNotice | null }>
  /** „Erneut versuchen“ / „Weitermachen“: goes on after the actions that already ran, never repeats them. */
  retry(): Promise<void>
  /** Messages were added by a conversation with OpenAI: the server thread does not know them. */
  addedByVoice(): void
  /** The latest messages came from such a conversation: results of client tools start no run here. */
  isAfterVoice(): boolean
}

type Part = UIMessage['parts'][number]
interface ToolPart {
  toolCallId: string
  state: string
}

const isClientTool = (part: Part) => isToolUIPart(part) && CLIENT_TOOL_NAMES.includes(getToolName(part))
const clientResults = (parts: Part[]) => parts.filter((p) => isClientTool(p) && (p as ToolPart).state === 'output-available')
const callId = (part: Part) => (part as unknown as ToolPart).toolCallId
const lastStepOf = (message: UIMessage) => message.parts.slice(message.parts.findLastIndex((p) => p.type === 'step-start') + 1)

/** Calls that can get no result any more (stream broken off or stopped) – otherwise they would show as running forever. */
function settled(message: UIMessage): UIMessage {
  let changed = false
  const parts = message.parts.map((p) => {
    if (!isToolUIPart(p)) return p
    const { state } = p as ToolPart
    // A complete client call is running here in the browser and gets its result from there.
    if (state !== 'input-streaming' && (state !== 'input-available' || isClientTool(p))) return p
    changed = true
    return { ...p, state: 'output-error', errorText: 'Abgebrochen.' } as Part
  })
  return changed ? { ...message, parts } : message
}

export function createAssistantChat(options: { chatId?: string; messages?: UIMessage[]; history?: string } = {}): ChatSession {
  const chatId = options.chatId ?? crypto.randomUUID()
  // A reopened chat continues in a fresh server thread (the old one may be gone, and must not be replayed twice).
  let threadId = options.history ? crypto.randomUUID() : chatId
  let history = options.history
  const notice = createStore<{ notice: ChatNotice | null }>()(() => ({ notice: null }))
  let continuations = 0
  let afterVoice = false
  /** What the server has: ids of user messages and of client tool calls whose result reached it. */
  const delivered = new Set<string>()
  /** What the running request carries; counts as delivered once it succeeded. */
  let sending: { ids: string[]; notes: number } = { ids: [], notes: 0 }

  const idsOf = (m: UIMessage) => (m.role === 'user' ? [m.id] : clientResults(m.parts).map(callId))
  const markDelivered = (messages: UIMessage[]) => {
    for (const id of messages.flatMap(idsOf)) delivered.add(id)
  }
  markDelivered(options.messages ?? [])

  /**
   * The messages of a request: the last one, and before it what an earlier (failed, stopped) request did not deliver.
   * Of the assistant's messages only the new results of client tools: the server has its own steps, texts and the
   * earlier results in memory and adds the new ones by message and call id. (Not the earlier results again: after a
   * failed run Mastra would drop the new result next to them, and the model would repeat the call.)
   */
  const outgoing = (messages: UIMessage[]): UIMessage[] =>
    messages
      .flatMap((m, i) => {
        const isLast = i === messages.length - 1
        if (m.role !== 'assistant') return isLast || !delivered.has(m.id) ? [m] : []
        const results = clientResults(m.parts)
        const fresh = results.filter((p) => !delivered.has(callId(p)))
        // Asked to go on although everything arrived (an empty answer): the latest result once more.
        const parts = fresh.length || !isLast ? fresh : results.slice(-1)
        return parts.length ? [{ id: m.id, role: m.role, parts }] : []
      })
      .slice(-50)

  const chat: Chat<UIMessage> = new Chat<UIMessage>({
    id: chatId,
    ...(options.messages ? { messages: options.messages } : {}),
    transport: new DefaultChatTransport({
      api: '/agent/chat',
      credentials: 'include',
      prepareSendMessagesRequest: ({ messages }) => {
        notice.setState({ notice: null })
        if (messages.at(-1)?.role === 'user') continuations = 0
        if (afterVoice) {
          // Spoken with OpenAI in between: go on in a new thread that gets everything so far as text.
          const earlier = messages.slice(0, -1)
          threadId = crypto.randomUUID()
          history = historyText(earlier)
          markDelivered(earlier)
          afterVoice = false
        }
        const out = outgoing(messages)
        sending = { ids: out.flatMap(idsOf), notes: pending.notes().length }
        return { body: { threadId, messages: out, activeView: buildActiveView(), ...(history ? { history } : {}) } }
      },
    }),
    onFinish: ({ isAbort, isError }) => {
      const last = chat.messages.at(-1)
      if (last?.role === 'assistant') {
        const next = settled(last)
        if (next !== last) chat.messages = [...chat.messages.slice(0, -1), next]
      }
      if (isAbort || isError) return
      for (const id of sending.ids) delivered.add(id)
      pending.ackNotes(sending.notes)
      sending = { ids: [], notes: 0 }
      if (endedEmpty(chat.messages.at(-1))) notice.setState({ notice: 'empty' })
    },
    // After the client tool results are in, the run continues by itself – only for results the server does not have yet:
    // when it stopped after one of its own tools (step limit) or answered nothing, asking again would go on forever.
    sendAutomaticallyWhen: ({ messages }) => {
      const last = messages.at(-1)
      if (afterVoice || !last || !lastAssistantMessageIsCompleteWithToolCalls({ messages })) return false
      if (!clientResults(lastStepOf(last)).some((p) => !delivered.has(callId(p)))) return false
      if (continuations >= MAX_CONTINUATIONS) {
        notice.setState({ notice: 'limit' })
        return false
      }
      continuations += 1
      return true
    },
    onToolCall: ({ toolCall }) => {
      const { toolName, toolCallId, input } = toolCall
      // Not awaited (AI SDK: awaiting inside onToolCall can deadlock).
      const respond = (output: unknown, byUser = false) => {
        if (byUser) continuations = 0
        void chat.addToolOutput({ tool: toolName, toolCallId, output: output as never })
      }
      if (isUiTool(toolName)) void Promise.resolve(runUiTool(toolName, input)).then((output) => respond(output))
      else if (toolName === 'ask_user' || isAssistantAction(toolName)) pending.register(toolCallId, toolName, input, respond)
    },
  })

  /** The run is over, but nothing was said after its last step (and no client tool is still at work). */
  const endedEmpty = (last: UIMessage | undefined): boolean => {
    if (last?.role !== 'assistant') return true
    const lastTool = last.parts.findLastIndex((p) => isToolUIPart(p))
    if (last.parts.slice(lastTool + 1).some((p) => p.type === 'text' && p.text.trim())) return false
    return !lastStepOf(last).some((p) => isClientTool(p) && (p as ToolPart).state !== 'output-error' && !delivered.has(callId(p)))
  }

  return {
    chatId,
    chat,
    notice,
    async retry() {
      continuations = 0
      notice.setState({ notice: null })
      const last = chat.messages.at(-1)
      // Nothing ran in the browser yet: simply ask again.
      if (last?.role !== 'assistant' || clientResults(last.parts).length === 0) return chat.regenerate()
      // Otherwise go on after the results; only the broken-off text of the failed step goes, it is written again.
      const step = lastStepOf(last)
      if (!step.some((p) => isToolUIPart(p) && (p as ToolPart).state === 'output-available'))
        chat.messages = [...chat.messages.slice(0, -1), { ...last, parts: last.parts.slice(0, last.parts.length - step.length) }]
      return chat.sendMessage()
    },
    addedByVoice() {
      if (afterVoice) return
      afterVoice = true
      chat.clearError()
      notice.setState({ notice: null })
    },
    isAfterVoice: () => afterVoice,
  }
}

/** German message for the panel: the server's own text, never raw JSON or an English library error. */
export function chatErrorText(error: Error): string {
  const fallback = 'Der Assistent ist gerade nicht erreichbar.'
  // Error in the stream: the server's text. (The SDK's and the browser's own errors have other names.)
  if (error.name === 'Error')
    return error.message && error.message.length < 200 && !/^\s*[{<[]/.test(error.message) ? error.message : fallback
  try {
    // Refused request: the message is the body of the response, { error, message }.
    const { message } = JSON.parse(error.message) as { message?: unknown }
    return typeof message === 'string' && message && message.length < 200 ? message : fallback
  } catch {
    return fallback
  }
}

const sessions = new Map<string, ChatSession>()

export function sessionFor(userId: string): ChatSession {
  let session = sessions.get(userId)
  if (!session) {
    session = createAssistantChat()
    sessions.set(userId, session)
  }
  return session
}

/** „Neuer Chat“: a fresh thread; open questions and suggestions are dropped. */
export function resetChat(userId: string): ChatSession {
  const old = sessions.get(userId)
  void old?.chat.stop()
  sessions.delete(userId)
  pending.clear()
  return sessionFor(userId)
}

/** Opens a stored chat: its messages are shown again and the model gets them as history. */
export function openStoredChat(userId: string, stored: StoredChat): ChatSession {
  const old = sessions.get(userId)
  void old?.chat.stop()
  pending.clear()
  const messages = restorable(stored.messages)
  const session = createAssistantChat({ chatId: stored.id, messages, history: historyText(messages) || ' ' })
  sessions.set(userId, session)
  return session
}
