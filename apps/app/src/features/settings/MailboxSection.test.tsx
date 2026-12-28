import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MailboxSection } from './MailboxSection'

const stored = {
  host: 'imap.example.at',
  port: 993,
  secure: true,
  username: 'datanorm@example.at',
  folder: 'INBOX',
  forwarders: '',
  enabled: false,
  hasPassword: true,
  lastCheckAt: null,
  lastCheckStatus: null,
  lastCheckMessage: '',
  updatedAt: '2026-12-11T10:00:00Z',
}

describe('settings → Datanorm mailbox', () => {
  afterEach(() => vi.unstubAllGlobals())

  function setup() {
    const saved: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') saved.push(JSON.parse(String(init.body)))
        const body = String(input).includes('/messages') ? { items: [] } : stored
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
      }),
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MailboxSection readOnly={false} />
      </QueryClientProvider>,
    )
    return { saved, user: userEvent.setup() }
  }

  it('asks for the password again when the server changes, and saves the forwarders', async () => {
    const { saved, user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Ändern' }))
    const save = screen.getByRole('button', { name: 'Speichern' })
    const forwarders = screen.getByLabelText('Weitergeleitet von')
    expect(forwarders).toHaveAccessibleDescription(/ursprüngliche Absender/)
    await user.type(forwarders, 'chef@firma.at')
    expect(save).toBeEnabled()

    const host = screen.getByLabelText('IMAP-Server')
    await user.type(host, '.neu')
    expect(save).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Verbindung testen' })).toBeDisabled()
    expect(screen.getByLabelText('Passwort')).toHaveAttribute('placeholder', expect.stringContaining('neu eingeben'))
    await user.type(screen.getByLabelText('Passwort'), 'pw')
    expect(save).toBeEnabled()
    await user.click(save)
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({ host: 'imap.example.at.neu', forwarders: 'chef@firma.at', password: 'pw' })
  })
})
