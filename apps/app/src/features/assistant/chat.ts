// One `Chat` (AI SDK) per user, kept outside React so switching the context tab doesn't lose the conversation.
// The server stores the thread (memory); the browser sends only the new message plus the current view.
// Client tools: view tools run right away; questions (`ask_user`) and actions wait in the pending store for the user –
// their answer/outcome is the tool result, then the run continues by itself.
import { Chat } from '@ai-sdk/react'
import { isAssistantAction } from '@hte/shared'
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls } from 'ai'
import type { UIMessage } from 'ai'
import { buildActiveView } from './activeView'
import { pending } from './pending'
import { isUiTool, runUiTool } from './uiTools'

export function createAssistantChat(): Chat<UIMessage> {
  const chat: Chat<UIMessage> = new Chat<UIMessage>({
    id: crypto.randomUUID(),
    transport: new DefaultChatTransport({
      api: '/agent/chat',
      credentials: 'include',
      // Memory lives on the server: only the newest message (the user's, or the assistant's one with tool results).
      prepareSendMessagesRequest: ({ id, messages }) => ({ body: { threadId: id, messages: messages.slice(-1), activeView: buildActiveView() } }),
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
  return chat
}

const chats = new Map<string, Chat<UIMessage>>()

export function chatFor(userId: string): Chat<UIMessage> {
  let chat = chats.get(userId)
  if (!chat) {
    chat = createAssistantChat()
    chats.set(userId, chat)
  }
  return chat
}

/** „Neuer Chat“: a fresh thread; open questions and suggestions are dropped. */
export function resetChat(userId: string): Chat<UIMessage> {
  const old = chats.get(userId)
  void old?.stop()
  chats.delete(userId)
  pending.clear()
  return chatFor(userId)
}
