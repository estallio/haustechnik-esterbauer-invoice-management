// One chat session (AI SDK `Chat`) per user, kept outside React so switching the context tab doesn't lose the
// conversation. The server keeps the model context of the current thread (memory); the browser sends only the new
// message plus the current view – and, for a reopened stored chat, its earlier part as text (`history.ts`).
// Client tools: view tools run right away; questions (`ask_user`) and actions wait in the pending store for the user –
// their answer/outcome is the tool result, then the run continues by itself.
import { Chat } from '@ai-sdk/react'
import { isAssistantAction } from '@hte/shared'
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls } from 'ai'
import type { UIMessage } from 'ai'
import { buildActiveView } from './activeView'
import { historyText, restorable } from './history'
import type { StoredChat } from './history'
import { pending } from './pending'
import { isUiTool, runUiTool } from './uiTools'

export interface ChatSession {
  /** Id of the stored chat (also the server thread of a new chat). */
  chatId: string
  chat: Chat<UIMessage>
  /** Reopened from storage: earlier part sent as text with every request. */
  history?: string
}

export function createAssistantChat(options: { chatId?: string; messages?: UIMessage[]; history?: string } = {}): ChatSession {
  const chatId = options.chatId ?? crypto.randomUUID()
  // A reopened chat continues in a fresh server thread (the old one may be gone, and must not be replayed twice).
  const threadId = options.history ? crypto.randomUUID() : chatId
  const history = options.history
  const chat: Chat<UIMessage> = new Chat<UIMessage>({
    id: chatId,
    ...(options.messages ? { messages: options.messages } : {}),
    transport: new DefaultChatTransport({
      api: '/agent/chat',
      credentials: 'include',
      // Memory lives on the server: only the newest message (the user's, or the assistant's one with tool results).
      prepareSendMessagesRequest: ({ messages }) => ({
        body: { threadId, messages: messages.slice(-1), activeView: buildActiveView(), ...(history ? { history } : {}) },
      }),
    }),
    // After the client tool results are in, the run continues by itself.
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    onToolCall: ({ toolCall }) => {
      const { toolName, toolCallId, input } = toolCall
      // Not awaited (AI SDK: awaiting inside onToolCall can deadlock).
      const respond = (output: unknown) => void chat.addToolOutput({ tool: toolName, toolCallId, output: output as never })
      if (isUiTool(toolName)) void Promise.resolve(runUiTool(toolName, input)).then(respond)
      else if (toolName === 'ask_user' || isAssistantAction(toolName)) pending.register(toolCallId, toolName, input, respond)
    },
  })
  return { chatId, chat, ...(history ? { history } : {}) }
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
