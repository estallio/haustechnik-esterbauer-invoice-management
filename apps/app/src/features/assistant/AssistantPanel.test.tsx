import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import { TooltipProvider } from '@/components/ui/tooltip'
import { workspaceStore } from '@/workspace/store'
import { AssistantPanel } from './AssistantPanel'

const rendered = vi.hoisted(() => ({ texts: [] as string[] }))
vi.mock('./RichText', async (original) => {
  const { RichText } = await original<typeof import('./RichText')>()
  return {
    RichText: (props: { text: string }) => {
      rendered.texts.push(props.text)
      return RichText(props)
    },
  }
})

const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
  })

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

describe('AssistantPanel', () => {
  beforeEach(() => workspaceStore.getState().reset())

  it('labels itself as KI-Assistent and has a microphone button', async () => {
    renderPanel()
    expect(screen.getByText('KI-Assistent')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Spracheingabe starten' })).toBeEnabled()
  })

  it('Enter sends, Shift+Enter inserts a newline; runs the UI tool in the browser and continues with its result', async () => {
    const user = userEvent.setup()
    const requests: { body: { threadId: string; messages: unknown[]; activeView: { tabs: { id: string }[] } } }[] = []
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        requests.push({ body: JSON.parse(String(init.body)) })
        call += 1
        if (call === 1) {
          return sse([
            { type: 'start', messageId: 'a1' },
            { type: 'start-step' },
            { type: 'tool-input-available', toolCallId: 'tc1', toolName: 'open_tabs', input: { targets: [{ page: 'customer', id: 'a' }, { page: 'customer', id: 'b' }], layout: 'split' } },
            { type: 'finish-step' },
            { type: 'finish', finishReason: 'tool-calls' },
          ])
        }
        return sse([
          { type: 'start', messageId: 'a1' },
          { type: 'start-step' },
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'Beide Kunden sind **nebeneinander** offen.' },
          { type: 'text-end', id: 't' },
          { type: 'finish-step' },
          { type: 'finish', finishReason: 'stop' },
        ])
      }),
    )
    renderPanel()
    const box = screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' })
    await user.type(box, 'Öffne Berger und Huber{Shift>}{Enter}{/Shift}nebeneinander')
    expect(box).toHaveValue('Öffne Berger und Huber\nnebeneinander')
    await user.keyboard('{Enter}')

    expect(await screen.findByText('nebeneinander', { selector: 'b' })).toBeInTheDocument()
    expect(requests).toHaveLength(2)
    // First request: new message + current view, no URL anywhere.
    expect(requests[0]!.body.messages).toHaveLength(1)
    expect(requests[0]!.body.activeView.tabs[0]!.id).toBe('home')
    expect(requests[0]!.body.threadId).toMatch(/\S+/)
    // Second request: the assistant message with the output of the UI tool, same thread.
    expect(requests[1]!.body.threadId).toBe(requests[0]!.body.threadId)
    expect(JSON.stringify(requests[1]!.body.messages)).toContain('output-available')
    // The workspace was changed by the tool.
    await waitFor(() => expect(workspaceStore.getState().layout).toBe('split'))
    expect(workspaceStore.getState().tabs.filter((t) => t.openedBy === 'assistant')).toHaveLength(2)
    expect(screen.getByText('2 Tabs nebeneinander geöffnet')).toBeInTheDocument()
    vi.unstubAllGlobals()
  })
})

/** An answer the test sends piece by piece. */
function openStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) })
  const encode = (chunks: unknown[]) => new TextEncoder().encode(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(''))
  return {
    response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    /** Sends and gives React a moment that is shorter than the throttle. */
    push: (...chunks: unknown[]) =>
      act(async () => {
        controller.enqueue(encode(chunks))
        await new Promise((r) => setTimeout(r, 10))
      }),
    close: () => act(async () => controller.close()),
  }
}

describe('AssistantPanel while an answer streams in', () => {
  beforeEach(() => {
    workspaceStore.getState().reset()
    rendered.texts = []
  })
  afterEach(() => vi.unstubAllGlobals())
  const ask = async () => {
    const user = userEvent.setup()
    renderPanel()
    await user.type(screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' }), 'Frage{Enter}')
    return user
  }
  const delta = (t: string) => ({ type: 'text-delta', id: 't', delta: t })

  it('shows the first words, a starting tool and later words at once, long before the end', async () => {
    const stream = openStream()
    vi.stubGlobal('fetch', vi.fn(async () => stream.response))
    await ask()
    await stream.push({ type: 'start', messageId: 'a1' }, { type: 'start-step' }, { type: 'text-start', id: 't' }, delta('Ich schaue'))
    expect(screen.getByText('Ich schaue')).toBeInTheDocument()
    await stream.push(delta(' nach.'))
    expect(await screen.findByText('Ich schaue nach.')).toBeInTheDocument()
    await stream.push({ type: 'text-end', id: 't' }, { type: 'tool-input-start', toolCallId: 's1', toolName: 'search_documents' })
    // The row in the message and the status line, before the input of the call is complete.
    await waitFor(() => expect(screen.getAllByText('Suche Belege …')).toHaveLength(2))
    await stream.push({ type: 'tool-input-available', toolCallId: 's1', toolName: 'search_documents', input: {} }, { type: 'tool-output-available', toolCallId: 's1', output: 'x' }, { type: 'finish-step' })
    expect(await screen.findByText('Belege durchsucht')).toBeInTheDocument()
    await stream.push({ type: 'start-step' }, { type: 'tool-input-start', toolCallId: 'c1', toolName: 'create_customer' })
    expect(await screen.findByRole('group', { name: 'Aktion: Neuer Kunde' })).toHaveAttribute('aria-busy', 'true')
    await stream.close()
  })

  it('renders far less often than tokens arrive, and earlier messages not at all', async () => {
    const stream = openStream()
    const replies = [
      sse([{ type: 'start', messageId: 'a0' }, { type: 'start-step' }, { type: 'text-start', id: 't' }, delta('Erste Antwort'), { type: 'text-end', id: 't' }, { type: 'finish-step' }, { type: 'finish' }]),
      stream.response,
    ]
    vi.stubGlobal('fetch', vi.fn(async () => replies.shift()!))
    const user = await ask()
    expect(await screen.findByText('Erste Antwort')).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' }), 'Noch eine{Enter}')
    await stream.push({ type: 'start', messageId: 'a1' }, { type: 'start-step' }, { type: 'text-start', id: 't' }, delta('0'))
    rendered.texts = []
    for (let i = 0; i < 20; i++) await stream.push(...Array.from({ length: 5 }, () => delta('x')))
    await stream.push({ type: 'text-end', id: 't' }, { type: 'finish-step' }, { type: 'finish' })
    await stream.close()
    expect(await screen.findByText(`0${'x'.repeat(100)}`)).toBeInTheDocument()
    expect(rendered.texts.length).toBeLessThan(30)
    expect(rendered.texts).not.toContain('Erste Antwort')
  })

  it('a refused request shows its German message, not JSON; „Erneut versuchen“ asks again', async () => {
    const replies = [
      new Response('{"error":"payload_too_large","message":"Anfrage zu groß."}', { status: 413 }),
      sse([{ type: 'start', messageId: 'a1' }, { type: 'start-step' }, { type: 'text-start', id: 't' }, delta('Da bin ich.'), { type: 'text-end', id: 't' }, { type: 'finish-step' }, { type: 'finish' }]),
    ]
    vi.stubGlobal('fetch', vi.fn(async () => replies.shift()!))
    const user = await ask()
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Anfrage zu groß\.Erneut versuchen$/)
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(await screen.findByText('Da bin ich.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an answer that ends empty says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse([{ type: 'start', messageId: 'a1' }, { type: 'finish' }])))
    await ask()
    expect(await screen.findByRole('alert')).toHaveTextContent('Der Assistent hat aufgehört, ohne zu antworten.')
  })
})
