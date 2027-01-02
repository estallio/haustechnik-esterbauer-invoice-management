import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeApi, json, renderInTab } from '@/testKit'
import { MailSection } from './MailSection'

const stored = {
  username: 'app@example.at',
  smtpHost: 'mail.example.at',
  smtpPort: 587,
  imapHost: 'mail.example.at',
  imapPort: 993,
  fromAddress: 'app@example.at',
  replyTo: 'office@example.at',
  updatedAt: '2027-01-02T10:00:00Z',
}

describe('settings → E-Mail', () => {
  afterEach(() => vi.unstubAllGlobals())

  function setup(initial: typeof stored | null) {
    const sent: { path: string; body: unknown }[] = []
    fakeApi(({ method, url, body }) => {
      if (!url.pathname.startsWith('/api/mail-account')) return undefined
      if (method === 'GET') return json(initial)
      sent.push({ path: `${method} ${url.pathname}`, body })
      if (url.pathname.endsWith('/test')) return json({ smtp: { ok: true, message: 'Anmeldung erfolgreich.' }, imap: { ok: false, message: 'Server nicht gefunden.' } })
      return json(stored)
    })
    renderInTab(<MailSection readOnly={false} />)
    return { sent, user: userEvent.setup() }
  }

  it('sets up an account: one server and the address as user name are enough', async () => {
    const { sent, user } = setup(null)
    await user.click(await screen.findByRole('button', { name: 'Einrichten' }))
    await user.type(screen.getByLabelText('E-Mail-Adresse der App'), 'app@example.at')
    await user.type(screen.getByLabelText('Postausgangsserver (SMTP)'), 'mail.example.at')
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled()
    await user.type(screen.getByLabelText('Passwort'), 'pw')
    const input = { ...stored, password: 'pw', replyTo: '', updatedAt: undefined }
    await user.click(screen.getByRole('button', { name: 'Verbindung testen' }))
    expect(await screen.findByText(/Senden: Anmeldung erfolgreich/)).toBeInTheDocument()
    expect(screen.getByText(/Empfangen: Server nicht gefunden/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(sent.map((s) => s.path)).toEqual(['POST /api/mail-account/test', 'PUT /api/mail-account']))
    for (const { body } of sent) expect({ ...(body as object), updatedAt: undefined }).toEqual(input)
  })

  it('moving to another provider: the password has to be entered again', async () => {
    const { user } = setup(stored)
    await user.click(await screen.findByRole('button', { name: 'Ändern' }))
    expect(screen.getByLabelText('Passwort')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled()
    await user.type(screen.getByLabelText('Postausgangsserver (SMTP)'), '.neu')
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled()
    await user.type(screen.getByLabelText('Passwort'), 'pw')
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled()
  })
})
