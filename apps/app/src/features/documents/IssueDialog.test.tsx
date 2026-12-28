import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { editorFor, resetEditors } from '@/features/editor/editorStore'
import { result, storedDocument } from '@/features/editor/fixtures'
import { IssueDialog, openIssueDialog } from './IssueDialog'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('IssueDialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetEditors()
  })

  it('a failed issue: shows the error and hands the newer version to the open editor', async () => {
    let version = 1
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/checks')) return json(200, { checks: [], issuable: true })
        if (url.endsWith('/issue')) {
          version = 3 // step 1 and its compensation
          return json(502, { error: 'pdf_service_error', message: 'Der PDF-Dienst antwortet nicht.' })
        }
        return json(200, result(storedDocument({ version })))
      }),
    )
    const editor = editorFor(result(storedDocument()))
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <IssueDialog />
      </QueryClientProvider>,
    )
    openIssueDialog('doc-1')
    await screen.findByText('Keine Fehler oder Warnungen.')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Rechnung ausstellen' }))
    expect(await screen.findByText('Der PDF-Dienst antwortet nicht.')).toBeInTheDocument()
    expect(editor.state.base.version).toBe(3)
  })
})
