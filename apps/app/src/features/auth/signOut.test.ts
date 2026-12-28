import { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { qk } from '@/api/queries'
import { editorFor, resetEditors } from '@/features/editor/editorStore'
import { result, storedDocument } from '@/features/editor/fixtures'
import { fakeApi, json, serverError } from '@/testKit'
import { customerFormKey, openFormDraft, resetFormDrafts } from '@/workspace/formDrafts'
import { workspaceStore } from '@/workspace/store'
import { signOutSafely } from './signOut'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }))

const me = { id: 'u1', email: 'dev@example.at', name: 'Dev', role: 'admin' }
function setup() {
  const client = new QueryClient()
  client.setQueryData(qk.me, me)
  return { client, done: vi.fn() }
}
const lastToast = () => vi.mocked(toast.error).mock.lastCall!

beforeEach(() => {
  workspaceStore.getState().reset()
  resetEditors()
  resetFormDrafts()
  vi.mocked(toast.error).mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('signOutSafely', () => {
  it('saves open documents before the session ends', async () => {
    const order: string[] = []
    fakeApi(({ url }) => (order.push(url.pathname), json({ success: true })))
    const doc = storedDocument()
    const patch = vi.fn(async () => (order.push('save'), result({ ...doc, subject: 'neu', version: 2 })))
    editorFor(result(doc), { patch, load: async () => result(doc) }).edit((d) => ({ ...d, subject: 'neu' }))
    const { client, done } = setup()
    await signOutSafely(client, done)
    expect(order).toEqual(['save', '/api/auth/sign-out'])
    expect(done).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(qk.me)).toBeNull()
  })

  it('stays signed in when a document could not be saved, until the user insists', async () => {
    const { requests } = fakeApi(() => json({ success: true }))
    const doc = storedDocument()
    const patch = vi.fn(async () => {
      throw new ApiError(500, { error: 'internal', message: 'kaputt' })
    })
    editorFor(result(doc), { patch, load: async () => result(doc) }).edit((d) => ({ ...d, subject: 'neu' }))
    const { client, done } = setup()
    await signOutSafely(client, done)
    expect(requests).toEqual([])
    expect(done).not.toHaveBeenCalled()
    expect(client.getQueryData(qk.me)).toEqual(me)
    const [, options] = lastToast() as unknown as [string, { action: { label: string; onClick: () => void } }]
    expect(options.action.label).toBe('Trotzdem abmelden')
    options.action.onClick()
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
  })

  it('warns about unsaved master data', async () => {
    fakeApi(() => json({ success: true }))
    const { client, done } = setup()
    openFormDraft(customerFormKey('k1'), { phone: '0732' })
    await signOutSafely(client, done)
    expect(done).not.toHaveBeenCalled()
    expect(lastToast()[0]).toMatch(/ungespeicherte Änderungen/)
  })

  it('keeps the data and says so when the server does not confirm', async () => {
    fakeApi(() => serverError())
    const { client, done } = setup()
    await signOutSafely(client, done)
    expect(done).not.toHaveBeenCalled()
    expect(client.getQueryData(qk.me)).toEqual(me)
    expect(lastToast()[0]).toMatch(/^Abmelden fehlgeschlagen/)
  })

  it('an expired session counts as signed out', async () => {
    fakeApi(() => json({ code: 'unauthorized', message: 'Nicht angemeldet.' }, 401))
    const { client, done } = setup()
    await signOutSafely(client, done)
    expect(done).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(qk.me)).toBeNull()
  })
})
