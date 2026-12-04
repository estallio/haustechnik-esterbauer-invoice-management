import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { UIMessage } from 'ai'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import { TooltipProvider } from '@/components/ui/tooltip'
import { workspaceStore } from '@/workspace/store'
import { AssistantPanel } from './AssistantPanel'
import { chatTitle, historyText, restorable, setChatStore } from './history'
import type { ChatStore, StoredChat } from './history'

const user = (id: string, text: string) => ({ id, role: 'user', parts: [{ type: 'text', text }] }) as UIMessage
const assistant = (id: string, parts: unknown[]) => ({ id, role: 'assistant', parts }) as UIMessage

const conversation: UIMessage[] = [
  user('u1', 'Leg ein Angebot für Andrea Huber an.'),
  assistant('a1', [
    { type: 'text', text: 'Ich leg das Angebot an.' },
    { type: 'tool-search_customers', toolCallId: 's1', state: 'output-available', input: { q: 'Huber' }, output: { big: 'x'.repeat(5000) } },
    {
      type: 'tool-create_document',
      toolCallId: 'c1',
      state: 'output-available',
      input: {},
      output: { status: 'executed', summary: 'Angebot 2026-008 für Dr. Andrea Huber angelegt und geöffnet.', documentId: 'd1' },
    },
    { type: 'tool-ask_user', toolCallId: 'q1', state: 'output-available', input: { question: 'Welche Positionen?' }, output: { answer: 'Wartung pauschal 180 Euro', via: 'text' } },
    { type: 'tool-ask_user', toolCallId: 'q2', state: 'input-available', input: { question: 'Betreff?' } },
  ]),
]

describe('stored chats: helpers', () => {
  it('title is the first user message', () => {
    expect(chatTitle(conversation)).toBe('Leg ein Angebot für Andrea Huber an.')
    expect(chatTitle([])).toBe('Chat')
  })

  it('open tool calls become errors so the chat can go on', () => {
    const parts = restorable(conversation)[1]!.parts as { toolCallId?: string; state?: string }[]
    expect(parts.find((p) => p.toolCallId === 'q2')?.state).toBe('output-error')
    expect(parts.find((p) => p.toolCallId === 'q1')?.state).toBe('output-available')
  })

  it('history text: what was said, asked and done – no lookup results', () => {
    const text = historyText(conversation)
    expect(text).toContain('Benutzer: Leg ein Angebot für Andrea Huber an.')
    expect(text).toContain('Assistent: Ich leg das Angebot an.')
    expect(text).toContain('Aktion Neuer Beleg: Angebot 2026-008 für Dr. Andrea Huber angelegt und geöffnet.')
    expect(text).toContain('Frage: Welche Positionen? → Antwort: Wartung pauschal 180 Euro')
    expect(text).toContain('Frage: Betreff? → nicht beantwortet')
    expect(text).not.toContain('xxxxx')
  })
})

const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
  })

function memoryStore(initial: StoredChat[] = []): ChatStore & { chats: Map<string, StoredChat> } {
  const chats = new Map(initial.map((c) => [c.id, c]))
  return {
    chats,
    list: async () => [...chats.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    get: async (id) => {
      const chat = chats.get(id)
      if (!chat) throw new Error('404')
      return chat
    },
    save: async (id, title, messages) => {
      const now = new Date().toISOString()
      chats.set(id, { id, title, messages, messageCount: messages.length, createdAt: chats.get(id)?.createdAt ?? now, updatedAt: now })
    },
    remove: async (id) => void chats.delete(id),
  }
}

function renderPanel(userId: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(qk.me, { id: userId, name: 'Anna', email: 'a@example.at', role: 'user' })
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AssistantPanel />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('stored chats: panel', () => {
  beforeEach(() => workspaceStore.getState().reset())

  it('saves after the turn; a reopened chat shows its messages and sends them as history in a fresh thread', async () => {
    const store = memoryStore()
    setChatStore(store)
    const bodies: { threadId: string; history?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)))
        return sse([
          { type: 'start', messageId: `a${bodies.length}` },
          { type: 'start-step' },
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: `Antwort ${bodies.length}` },
          { type: 'text-end', id: 't' },
          { type: 'finish-step' },
          { type: 'finish', finishReason: 'stop' },
        ])
      }),
    )
    const u = userEvent.setup()
    const view = renderPanel('user-store-1')
    await u.type(screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' }), 'Wie viele Kunden gibt es?{Enter}')
    expect(await screen.findByText('Antwort 1')).toBeInTheDocument()
    await waitFor(() => expect(store.chats.size).toBe(1))
    const [saved] = [...store.chats.values()]
    expect(saved!.title).toBe('Wie viele Kunden gibt es?')
    expect(saved!.messages).toHaveLength(2)
    expect(bodies[0]!.history).toBeUndefined()

    // „Neuer Chat“, then open the stored one from „Verlauf“.
    await u.click(screen.getByRole('button', { name: 'Neuer Chat' }))
    expect(screen.queryByText('Antwort 1')).toBeNull()
    await u.click(screen.getByRole('button', { name: 'Verlauf' }))
    await u.click(await screen.findByRole('button', { name: /^Wie viele Kunden gibt es\?/ }))
    expect(await screen.findByText('Antwort 1')).toBeInTheDocument()
    await u.type(screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' }), 'Und Rechnungen?{Enter}')
    expect(await screen.findByText('Antwort 2')).toBeInTheDocument()
    expect(bodies[1]!.history).toContain('Benutzer: Wie viele Kunden gibt es?')
    expect(bodies[1]!.history).toContain('Assistent: Antwort 1')
    expect(bodies[1]!.threadId).not.toBe(bodies[0]!.threadId)
    await waitFor(() => expect(store.chats.get(saved!.id)!.messages).toHaveLength(4))
    view.unmount()
    vi.unstubAllGlobals()
  })

  it('after a reload the latest chat of the last day opens again', async () => {
    const now = new Date().toISOString()
    setChatStore(memoryStore([{ id: 'old', title: 'Umsatz', messageCount: 2, createdAt: now, updatedAt: now, messages: [user('u1', 'Wie viel Umsatz?'), assistant('a1', [{ type: 'text', text: '1.230,50 € brutto' }])] }]))
    renderPanel('user-store-2')
    expect(await screen.findByText('1.230,50 € brutto')).toBeInTheDocument()
  })
})
