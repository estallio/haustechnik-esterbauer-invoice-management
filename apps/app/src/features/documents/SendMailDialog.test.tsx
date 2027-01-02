import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import { resetEditors } from '@/features/editor/editorStore'
import { result, storedDocument } from '@/features/editor/fixtures'
import { fakeApi, json, renderInTab, testClient } from '@/testKit'
import { SendMailDialog, openSendMailDialog } from './SendMailDialog'

const draft = {
  configured: true,
  state: 'ready' as 'ready' | 'not_issued' | 'outdated',
  recipients: ['kunde@example.at'],
  subject: 'Angebot 2027-001',
  text: 'Sehr geehrte Damen und Herren',
  office: 'office@example.at',
  filename: 'Angebot 2027-001.pdf',
  version: 1,
}

describe('SendMailDialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetEditors()
  })

  function setup(options: { type: 'OFFER' | 'INVOICE'; draft?: Partial<typeof draft>; role?: string; fail?: boolean }) {
    let current = { ...draft, ...options.draft }
    const posts: { path: string; body: unknown }[] = []
    fakeApi(({ method, url, body }) => {
      const path = url.pathname.replace('/api/documents/doc-1', '')
      const doc = { ...storedDocument({ version: current.version }), type: options.type }
      if (method === 'POST') posts.push({ path, body })
      if (path === '/mail-draft') return json(current)
      if (path === '/issue') {
        current = { ...current, state: 'ready', version: 5 }
        return json({ ...result({ ...doc, version: 5 } as never), file: {} })
      }
      if (path === '/mails') {
        if (options.fail) return json({ error: 'mail_error', message: 'Server nicht erreichbar – Adresse und Port prüfen.' }, 502)
        return json({ id: 'm1', note: '', status: 'sent', ...(body as object) }, 201)
      }
      return json(result(doc as never))
    })
    const client = testClient()
    client.setQueryData(qk.me, { id: 'u1', email: 'dev@example.at', name: 'Dev', role: options.role ?? 'user', authMethod: 'session' })
    renderInTab(<SendMailDialog />, { client })
    act(() => openSendMailDialog('doc-1'))
    return { posts, user: userEvent.setup() }
  }

  it('sends nothing until the button is pressed; several recipients, copy to the office', async () => {
    const { posts, user } = setup({ type: 'INVOICE' })
    const to = await screen.findByLabelText('An')
    expect(to).toHaveValue('kunde@example.at')
    expect(screen.getByLabelText('Kopie an office@example.at')).toBeChecked()
    expect(posts).toEqual([])
    await user.type(to, ', zweite@example.at')
    await user.click(screen.getByRole('button', { name: 'Senden' }))
    expect(await screen.findByText('Gesendet')).toBeInTheDocument()
    expect(posts).toEqual([
      {
        path: '/mails',
        body: { recipients: ['kunde@example.at', 'zweite@example.at'], subject: draft.subject, text: draft.text, copyToOffice: true, version: 1 },
      },
    ])
    await user.click(screen.getAllByRole('button', { name: 'Schließen' })[0]!)
  })

  it('an offer is issued first, then sent in its new version', async () => {
    const { posts, user } = setup({ type: 'OFFER', draft: { state: 'not_issued' } })
    await user.click(await screen.findByRole('button', { name: 'Ausstellen und weiter' }))
    await user.click(await screen.findByRole('button', { name: 'Senden' }))
    expect(await screen.findByText('Gesendet')).toBeInTheDocument()
    expect(posts.map((p) => p.path)).toEqual(['/issue', '/mails'])
    expect(posts[1]!.body).toMatchObject({ version: 5 })
    await user.click(screen.getAllByRole('button', { name: 'Schließen' })[0]!)
  })

  it('an invoice that is not issued cannot be sent', async () => {
    const first = setup({ type: 'INVOICE', draft: { state: 'not_issued' } })
    expect(await screen.findByRole('button', { name: 'Rechnung ausstellen' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Senden' })).not.toBeInTheDocument()
    await first.user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(first.posts).toEqual([])
  })

  it('a failure is shown and keeps what was typed', async () => {
    const { user } = setup({ type: 'INVOICE', fail: true })
    await user.type(await screen.findByLabelText('Text'), ' – eigener Satz')
    await user.click(screen.getByRole('button', { name: 'Senden' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Server nicht erreichbar')
    expect(screen.getByLabelText('Text')).toHaveValue(`${draft.text} – eigener Satz`)
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
  })

  it('without a mail account only an administrator is led to the settings', async () => {
    const { user } = setup({ type: 'INVOICE', draft: { configured: false } })
    expect(await screen.findByText(/macht ein Administrator/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'E-Mail einrichten' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
