// Closing document tabs never loses changes (H2), reopening a tab whose save is still running reuses its editor (M7),
// signing in again retries failed saves (L4).
import { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { qk } from '@/api/queries'
import type { DocumentResult, DocumentUpdateInput, StoredDocument } from '@/api/types'
import { HOME_TAB_ID, workspaceStore } from '@/workspace/store'
import { closeTabSafely, configureEditors, discardAndCloseTab, editorFor, getEditor, resetEditors } from './editorStore'
import type { EditorDeps } from './editorStore'
import { result, storedDocument } from './fixtures'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn(), info: vi.fn(), success: vi.fn() } }))

function server() {
  let doc: StoredDocument = storedDocument()
  const patch = vi.fn(async (_id: string, body: DocumentUpdateInput): Promise<DocumentResult> => {
    if (body.version !== doc.version)
      throw new ApiError(409, { error: 'version_conflict', message: 'Der Beleg wurde inzwischen geändert.' })
    const { version: _v, ...fields } = body
    doc = { ...doc, ...fields, version: doc.version + 1 } as StoredDocument
    return result(doc)
  })
  const deps: EditorDeps = { patch, load: async () => result(doc), autosaveMs: 60_000 }
  return { patch, deps, doc: () => doc }
}

const ws = () => workspaceStore.getState()
const openDocTab = () => ws().openTab({ page: 'document', id: 'doc-1' }, { title: 'Angebot 2026-010 · Berger' })
const tabOpen = (id: string) => ws().tabs.some((t) => t.id === id)

beforeEach(() => {
  ws().reset()
  resetEditors()
  vi.mocked(toast.error).mockClear()
})
afterEach(() => resetEditors())

describe('closing a document tab', () => {
  it('saves unsaved changes first (awaited), then closes', async () => {
    const { patch, deps, doc } = server()
    const tab = openDocTab()
    const editor = editorFor(result(doc()), deps)
    editor.edit((d) => ({ ...d, subject: 'Vor dem Schließen' }))
    expect(await closeTabSafely(tab)).toBe(true)
    expect(patch).toHaveBeenCalledTimes(1)
    expect(doc().subject).toBe('Vor dem Schließen')
    expect(tabOpen(tab)).toBe(false)
  })

  it('keeps the tab open with „Erneut versuchen“ / „Verwerfen“ when saving fails (offline, session expired)', async () => {
    const { patch, deps, doc } = server()
    const tab = openDocTab()
    const editor = editorFor(result(doc()), deps)
    patch.mockRejectedValueOnce(new ApiError(0, { error: 'network_error', message: 'Der Server ist nicht erreichbar.' }))
    editor.edit((d) => ({ ...d, subject: 'Offline getippt' }))
    expect(await closeTabSafely(tab)).toBe(false)
    expect(tabOpen(tab)).toBe(true)
    expect(ws().activeTabId).toBe(tab)
    expect(editor.state.draft.subject).toBe('Offline getippt')
    const [message, options] = vi.mocked(toast.error).mock.calls[0]!
    expect(message).toBe('Nicht gespeichert – der Tab bleibt offen')
    expect(options).toMatchObject({ action: { label: 'Erneut versuchen' }, cancel: { label: 'Verwerfen' } })
    // „Erneut versuchen“ once the server is back: saved and closed.
    await (options as unknown as { action: { onClick: () => void } }).action.onClick()
    await vi.waitFor(() => expect(tabOpen(tab)).toBe(false))
    expect(doc().subject).toBe('Offline getippt')
  })

  it('„Verwerfen“ closes without saving', async () => {
    const { patch, deps, doc } = server()
    const tab = openDocTab()
    const editor = editorFor(result(doc()), deps)
    patch.mockRejectedValue(new ApiError(401, { error: 'unauthorized', message: 'Nicht angemeldet.' }))
    editor.edit((d) => ({ ...d, subject: 'weg damit' }))
    expect(await closeTabSafely(tab)).toBe(false)
    discardAndCloseTab(tab)
    expect(tabOpen(tab)).toBe(false)
    expect(getEditor('doc-1')).toBeUndefined()
    expect(doc().subject).toBe('')
  })

  it('a version conflict keeps the tab open and asks for a decision in the tab (no blind retry)', async () => {
    const { patch, deps, doc } = server()
    const tab = openDocTab()
    const editor = editorFor(result(doc()), deps)
    await deps.patch('doc-1', { version: 1, projectName: 'anderswo' })
    patch.mockClear()
    editor.edit((d) => ({ ...d, subject: 'Mein Betreff' }))
    expect(await closeTabSafely(tab)).toBe(false)
    expect(editor.state.error?.kind).toBe('conflict')
    expect(tabOpen(tab)).toBe(true)
    const [, options] = vi.mocked(toast.error).mock.calls[0]!
    expect(options).not.toHaveProperty('action')
    expect(await closeTabSafely(tab)).toBe(false)
    expect(patch).toHaveBeenCalledTimes(1) // the second try didn't send the stale version again
  })

  it('closes clean tabs right away', async () => {
    const { patch, deps, doc } = server()
    const tab = openDocTab()
    editorFor(result(doc()), deps)
    expect(await closeTabSafely(tab)).toBe(true)
    expect(patch).not.toHaveBeenCalled()
    expect(await closeTabSafely(HOME_TAB_ID)).toBe(false)
  })
})

describe('reopening a document whose tab was closed while saving', () => {
  it('reuses the still-saving editor instead of a stale copy (no conflict with its own save)', async () => {
    configureEditors(new QueryClient())
    const { patch, deps, doc } = server()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const realPatch = patch.getMockImplementation()!
    patch.mockImplementationOnce(async (id, body) => (await gate, realPatch(id, body)))
    const tab = openDocTab()
    const stale = result(doc())
    const editor = editorFor(stale, deps)
    editor.edit((d) => ({ ...d, subject: 'Vor dem Schließen' }))
    ws().closeTab(tab) // e.g. closed by other code: saved in the background
    await Promise.resolve()
    expect(getEditor('doc-1')).toBeUndefined()
    openDocTab()
    const reopened = editorFor(stale, deps) // the query cache still has the old version
    expect(reopened).toBe(editor)
    expect(reopened.state.draft.subject).toBe('Vor dem Schließen')
    release()
    await vi.waitFor(() => expect(reopened.state.saving).toBe(false))
    reopened.edit((d) => ({ ...d, headerText: 'Nach dem Wiederöffnen' }))
    expect(await reopened.save()).toBe(true)
    expect(reopened.state.error).toBeNull()
    expect(doc()).toMatchObject({ subject: 'Vor dem Schließen', headerText: 'Nach dem Wiederöffnen', version: 3 })
  })
})

describe('session expired while editing', () => {
  it('signing in again as the same user saves what failed meanwhile', async () => {
    const client = new QueryClient()
    configureEditors(client)
    const me = { id: 'u1', email: 'dev@example.at', name: 'Dev', role: 'admin' }
    client.setQueryData(qk.me, me)
    const { patch, deps, doc } = server()
    openDocTab()
    const editor = editorFor(result(doc()), deps)
    patch.mockRejectedValueOnce(new ApiError(401, { error: 'unauthorized', message: 'Nicht angemeldet.' }))
    editor.edit((d) => ({ ...d, subject: 'Nach Ablauf getippt' }))
    expect(await editor.save()).toBe(false)
    client.setQueryData(qk.me, null) // 401 handler
    client.setQueryData(qk.me, { ...me }) // signed in again
    await vi.waitFor(() => expect(doc().subject).toBe('Nach Ablauf getippt'))
    expect(editor.state).toMatchObject({ dirty: false, error: null })
  })
})
