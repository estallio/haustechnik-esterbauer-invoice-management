import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import { TooltipProvider } from '@/components/ui/tooltip'
import { workspaceStore } from '@/workspace/store'
import { AssistantPanel } from './AssistantPanel'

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

  it('labels itself as KI-Assistent and has a disabled microphone with tooltip text', async () => {
    renderPanel()
    expect(screen.getByText('KI-Assistent')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Spracheingabe starten' })).toBeDisabled()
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
