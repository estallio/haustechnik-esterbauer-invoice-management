// One `Chat` (AI SDK) per user, kept outside React so switching the context tab doesn't lose the conversation.
// The server stores the thread (memory); the browser sends only the new message plus the current view.
import { Chat } from '@ai-sdk/react'
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls } from 'ai'
import type { UIMessage } from 'ai'
import { buildActiveView } from './activeView'
import { isUiTool, runUiTool } from './uiTools'

export function createAssistantChat(): Chat<UIMessage> {
  const chat: Chat<UIMessage> = new Chat<UIMessage>({
    id: crypto.randomUUID(),
    transport: new DefaultChatTransport({
      api: '/agent/chat',
      credentials: 'include',
      // Memory lives on the server: only the newest message (the user's, or the assistant's one with UI tool results).
      prepareSendMessagesRequest: ({ id, messages }) => ({ body: { threadId: id, messages: messages.slice(-1), activeView: buildActiveView() } }),
    }),
    // After the UI tool results are in, the run continues by itself.
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    onToolCall: ({ toolCall }) => {
      if (!isUiTool(toolCall.toolName)) return
      // Not awaited (AI SDK: awaiting inside onToolCall can deadlock).
      void chat.addToolOutput({ tool: toolCall.toolName, toolCallId: toolCall.toolCallId, output: runUiTool(toolCall.toolName, toolCall.input) })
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

/** „Neuer Chat“: a fresh thread. */
export function resetChat(userId: string): Chat<UIMessage> {
  const old = chats.get(userId)
  void old?.stop()
  chats.delete(userId)
  return chatFor(userId)
}
