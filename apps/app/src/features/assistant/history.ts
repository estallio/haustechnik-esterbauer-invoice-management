// Stored chats (API `/api/assistant/chats`, per user): save after every finished turn, reopen the latest one after a
// reload, list/open/delete older ones. A reopened chat continues in a fresh server thread; its earlier part goes to the
// model as compact text (`historyText`), so nothing is said twice and old tool results are not replayed.
import { getToolName, isToolUIPart } from 'ai'
import type { UIMessage } from 'ai'
import { ASSISTANT_ACTIONS, isAssistantAction } from '@hte/shared'
import { api } from '@/api/client'

export interface ChatSummary {
  id: string
  title: string
  messageCount: number
  createdAt: string
  updatedAt: string
}

export interface StoredChat extends ChatSummary {
  messages: UIMessage[]
}

export interface ChatStore {
  list(): Promise<ChatSummary[]>
  get(id: string): Promise<StoredChat>
  save(id: string, title: string, messages: UIMessage[]): Promise<void>
  remove(id: string): Promise<void>
}

const apiStore: ChatStore = {
  list: async () => (await api.get<{ items: ChatSummary[] }>('/api/assistant/chats', { limit: 50 })).items,
  get: (id) => api.get<StoredChat>(`/api/assistant/chats/${encodeURIComponent(id)}`),
  save: async (id, title, messages) => {
    await api.put(`/api/assistant/chats/${encodeURIComponent(id)}`, { title, messages })
  },
  remove: async (id) => {
    await api.delete(`/api/assistant/chats/${encodeURIComponent(id)}`)
  },
}

let store: ChatStore | null = apiStore

/** Tests switch persistence off (null) or use an in-memory store. */
export function setChatStore(next: ChatStore | null): void {
  store = next
}

export const chatStore = (): ChatStore | null => store

const textOf = (m: UIMessage) =>
  m.parts
    .map((p) => (p.type === 'text' ? p.text : ''))
    .join('')
    .trim()

/** Title of a chat: its first user message, shortened. */
export function chatTitle(messages: UIMessage[]): string {
  const first = messages.find((m) => m.role === 'user')
  const text = (first ? textOf(first) : '').replace(/\s+/g, ' ')
  if (!text) return 'Chat'
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

/**
 * Messages of a stored chat made safe to continue: tool calls that never got a result (an open question, a reload in
 * the middle of a run) become errors, otherwise the next request would carry a call without result.
 */
export function restorable(messages: UIMessage[]): UIMessage[] {
  return messages.map((m) => {
    if (m.role !== 'assistant') return m
    let changed = false
    const parts = m.parts.map((p) => {
      if (!isToolUIPart(p)) return p
      const state = (p as { state: string }).state
      if (state === 'output-available' || state === 'output-error' || state === 'output-denied') return p
      changed = true
      return { ...p, state: 'output-error', errorText: 'Abgebrochen (Chat neu geladen).' } as typeof p
    })
    return changed ? { ...m, parts } : m
  })
}

const MAX_HISTORY = 20_000
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/**
 * The chat as compact text for the model: what the user said, what the assistant answered, which questions were
 * answered how and which changes ran (their one-line summary). Lookups are left out. Newest part wins when too long.
 */
export function historyText(messages: UIMessage[]): string {
  const lines: string[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      const text = textOf(m)
      if (text) lines.push(`Benutzer: ${clip(text, 1500)}`)
      continue
    }
    if (m.role !== 'assistant') continue
    for (const p of m.parts) {
      if (p.type === 'text' && p.text.trim()) lines.push(`Assistent: ${clip(p.text.trim(), 1500)}`)
      else if (isToolUIPart(p)) {
        const name = getToolName(p)
        const { input, output, state } = p as { input?: unknown; output?: unknown; state: string }
        if (name === 'ask_user') {
          const question = (input as { question?: string } | undefined)?.question ?? ''
          const answer = (output as { answer?: string } | undefined)?.answer
          lines.push(`Frage: ${clip(question, 300)} → ${answer ? `Antwort: ${clip(answer, 300)}` : 'nicht beantwortet'}`)
        } else if (isAssistantAction(name)) {
          const o = output as { status?: string; summary?: string; error?: string } | undefined
          const label = ASSISTANT_ACTIONS[name].label
          if (state !== 'output-available' || !o) lines.push(`Aktion ${label}: abgebrochen`)
          else if (o.status === 'executed') lines.push(`Aktion ${label}: ${clip(o.summary ?? 'ausgeführt', 300)}`)
          else if (o.status === 'failed') lines.push(`Aktion ${label}: fehlgeschlagen (${clip(o.error ?? '', 200)})`)
          else lines.push(`Aktion ${label}: nicht ausgeführt`)
        }
      }
    }
  }
  let text = lines.join('\n')
  if (text.length > MAX_HISTORY) text = `…\n${text.slice(text.length - MAX_HISTORY + 2)}`
  return text
}
