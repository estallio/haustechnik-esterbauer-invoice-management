// Rendering pages in tests: a query client, a workspace tab and a fake API (not imported by the app).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TabContext } from '@/workspace/TabContext'
import { workspaceStore } from '@/workspace/store'

// Missing in jsdom, used by cmdk and Radix.
Element.prototype.scrollIntoView ??= () => {}
Element.prototype.hasPointerCapture ??= () => false

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
export const serverError = () => json({ error: 'internal', message: 'Interner Fehler.' }, 500)
export const page = <T,>(items: T[], total = items.length, offset = 0) => json({ items, total, limit: 200, offset })

type Handler = (request: { method: string; url: URL; body: unknown }) => Response | undefined | Promise<Response | undefined>

/** Replaces `fetch`; unanswered requests get an empty list. Returns the mock and the requests so far („GET /api/…“). */
export function fakeApi(handler: Handler) {
  const requests: string[] = []
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    requests.push(`${method} ${url.pathname}${url.search}`)
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
    return (await handler({ method, url, body })) ?? page([])
  })
  vi.stubGlobal('fetch', fetchMock)
  return { requests }
}

export const testClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

/** Renders inside the app's providers, as the content of the tab `tabId` (default: the active tab). */
export function renderInTab(ui: ReactNode, { client = testClient(), tabId = workspaceStore.getState().activeTabId } = {}) {
  const tab = workspaceStore.getState().tabs.find((t) => t.id === tabId)!
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TabContext.Provider value={{ tabId, target: tab.target, inSplit: false }}>{children}</TabContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  )
  const view = render(wrap(ui))
  return { ...view, client, rerender: (next: ReactNode) => view.rerender(wrap(next)) }
}
