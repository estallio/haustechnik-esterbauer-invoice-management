// The dialog in the panel: the assistant asks („Für welchen Kunden?“), the user answers with a click or by typing, the
// assistant then acts directly (result line with „Rückgängig“), and every tool result goes back to the server.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import { TooltipProvider } from '@/components/ui/tooltip'
import { workspaceStore } from '@/workspace/store'
import type { ActionDeps } from './actions'
import { AssistantPanel } from './AssistantPanel'
import { pending, setActionDeps } from './pending'

const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
  })
const toolCall = (toolCallId: string, toolName: string, input: unknown) =>
  sse([
    { type: 'start', messageId: 'a1' },
    { type: 'start-step' },
    { type: 'tool-input-available', toolCallId, toolName, input },
    { type: 'finish-step' },
    { type: 'finish', finishReason: 'tool-calls' },
  ])
const text = (t: string) =>
  sse([
    { type: 'start', messageId: 'a1' },
    { type: 'start-step' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: t },
    { type: 'text-end', id: 't' },
    { type: 'finish-step' },
    { type: 'finish', finishReason: 'stop' },
  ])

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(qk.me, { id: `user-${Math.random()}`, name: 'Anna', email: 'a@example.at', role: 'user' })
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AssistantPanel />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('assistant dialog', () => {
  beforeEach(() => {
    workspaceStore.getState().reset()
    pending.clear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    setActionDeps(undefined)
  })

  it('question → answer by click → customer created directly → result line with Rückgängig', async () => {
    const user = userEvent.setup()
    const post = vi.fn(async () => ({ id: 'c-new', customerNumber: 'K-0042', name: 'Hans Maier', address: '', updatedAt: 'x' }))
    setActionDeps({
      api: { get: vi.fn(), post, patch: vi.fn(), delete: vi.fn() } as unknown as ActionDeps['api'],
      ensureEditor: vi.fn(),
      getEditor: () => undefined,
      openTab: () => 'tab-1',
      closeTabsOf: vi.fn(),
      forgetEditors: vi.fn(),
      invalidate: vi.fn(),
      flash: vi.fn(),
      isAdmin: () => false,
      today: () => '2026-12-03',
      newId: () => 'n1',
    })
    const bodies: { messages: unknown[] }[] = []
    const replies = [
      toolCall('q1', 'ask_user', { question: 'Für welchen Kunden?', choices: ['Bestehender Kunde', 'Neuer Kunde'] }),
      toolCall('c1', 'create_customer', { name: 'Hans Maier' }),
      text('Kunde Hans Maier ist angelegt. Passt das so?'),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)))
        return replies.shift()!
      }),
    )
    renderPanel()
    await user.type(screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' }), 'Leg mir eine neue Rechnung an{Enter}')

    expect(await screen.findByText('Für welchen Kunden?')).toBeInTheDocument()
    // Waiting for the answer: the composer says how to answer.
    expect(screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' })).toHaveAttribute('placeholder', expect.stringContaining('Leertaste'))
    await user.click(screen.getByRole('button', { name: 'Neuer Kunde' }))

    expect(await screen.findByText('Kunde „Hans Maier“ angelegt (K-0042).')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeInTheDocument()
    expect(await screen.findByText('Kunde Hans Maier ist angelegt. Passt das so?')).toBeInTheDocument()
    expect(post).toHaveBeenCalledWith('/api/customers', { name: 'Hans Maier' })
    // The answer and the outcome went back as tool results.
    expect(JSON.stringify(bodies[1]!.messages)).toContain('"answer":"Neuer Kunde"')
    expect(JSON.stringify(bodies[2]!.messages)).toContain('"status":"executed"')
  })

  it('a typed answer while a question is open goes to the question, not as a new message', async () => {
    const user = userEvent.setup()
    const bodies: { messages: { role: string; parts: unknown[] }[] }[] = []
    const replies = [toolCall('q1', 'ask_user', { question: 'Wie heißt der Kunde?' }), text('Danke.')]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)))
        return replies.shift()!
      }),
    )
    renderPanel()
    const box = screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' })
    await user.type(box, 'Neuer Kunde{Enter}')
    expect(await screen.findByText('Wie heißt der Kunde?')).toBeInTheDocument()
    await waitFor(() => expect(box).toHaveFocus())
    await user.type(box, 'Hans Maier, Hauptstraße 1 in Linz{Enter}')
    expect(await screen.findByText('Danke.')).toBeInTheDocument()
    expect(bodies).toHaveLength(2)
    expect(bodies[1]!.messages[0]!.role).toBe('assistant')
    expect(JSON.stringify(bodies[1]!.messages)).toContain('Hans Maier, Hauptstraße 1 in Linz')
  })
})
