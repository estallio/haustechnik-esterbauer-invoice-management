import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeApi, json, renderInTab } from '@/testKit'
import { workspaceStore } from '@/workspace/store'
import { MailboxSection } from './MailboxSection'

const stored = {
  account: 'app@example.at' as string | null,
  folder: 'INBOX',
  forwarders: '',
  enabled: false,
  lastCheckAt: null,
  lastCheckStatus: null,
  lastCheckMessage: '',
}

describe('settings → Datanorm mails', () => {
  afterEach(() => vi.unstubAllGlobals())

  function setup(account: string | null = stored.account) {
    const saved: unknown[] = []
    let current = { ...stored, account }
    fakeApi(({ method, url, body }) => {
      if (url.pathname !== '/api/datanorm-mailbox') return undefined
      if (method === 'PUT') {
        saved.push(body)
        current = { ...current, ...(body as object) }
      }
      return json(current)
    })
    renderInTab(<MailboxSection readOnly={false} />)
    return { saved, user: userEvent.setup() }
  }

  it('saves the forwarders and the hourly check, each on its own', async () => {
    const { saved, user } = setup()
    const forwarders = await screen.findByLabelText('Weitergeleitet von')
    expect(forwarders).toHaveAccessibleDescription(/ursprüngliche Absender/)
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled()
    await user.type(forwarders, 'chef@firma.at')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await user.click(screen.getByLabelText('stündlich prüfen'))
    await waitFor(() => expect(saved).toEqual([{ forwarders: 'chef@firma.at' }, { enabled: true }]))
    expect(screen.getByLabelText('Weitergeleitet von')).toHaveValue('chef@firma.at')
  })

  it('without a mail account it leads to the settings', async () => {
    const { user } = setup(null)
    await user.click(await screen.findByRole('button', { name: 'E-Mail einrichten' }))
    expect(screen.queryByLabelText('Weitergeleitet von')).not.toBeInTheDocument()
    expect(workspaceStore.getState().tabs.find((t) => t.id === workspaceStore.getState().activeTabId)?.target).toEqual({ page: 'settings', section: 'mail' })
  })
})
