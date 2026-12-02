import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import type { DocumentResult, DocumentUpdateInput, StoredDocument } from '@/api/types'
import { EditorController } from './editorStore'
import { storedDocument, result } from './fixtures'
import { insertPosition, newPosition, updateLine } from './model'

function setup() {
  let server: StoredDocument = storedDocument()
  const patch = vi.fn(async (_id: string, body: DocumentUpdateInput): Promise<DocumentResult> => {
    if (body.version !== server.version)
      throw new ApiError(409, { error: 'version_conflict', message: 'Der Beleg wurde inzwischen geändert.' })
    const { version: _v, ...fields } = body
    server = { ...server, ...fields, version: server.version + 1 } as StoredDocument
    return result(server)
  })
  const load = vi.fn(async () => result(server))
  const editor = new EditorController(result(server), { patch, load, autosaveMs: 1500 })
  return {
    editor,
    patch,
    load,
    server: () => server,
    /** Another user saves a change. */
    changeOnServer: (fields: Partial<StoredDocument>) => {
      server = { ...server, ...fields, version: server.version + 1 } as StoredDocument
    },
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('EditorController', () => {
  it('autosaves 1.5 s after the last change with the version and only the changed fields', async () => {
    const { editor, patch, server } = setup()
    editor.edit((d) => ({ ...d, subject: 'Bad' }), { key: 'subject' })
    expect(editor.state.dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    editor.edit((d) => ({ ...d, subject: 'Badsanierung' }), { key: 'subject' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(patch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(600)
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch.mock.calls[0]![1]).toEqual({ subject: 'Badsanierung', version: 1 })
    expect(editor.state.dirty).toBe(false)
    expect(editor.state.base.version).toBe(2)
    expect(server().subject).toBe('Badsanierung')
  })

  it('typing in one field is one undo step; undo and redo restore the draft', () => {
    const { editor } = setup()
    editor.edit((d) => ({ ...d, subject: 'B' }), { key: 'subject' })
    editor.edit((d) => ({ ...d, subject: 'Ba' }), { key: 'subject' })
    editor.edit((d) => ({ ...d, subject: 'Bad' }), { key: 'subject' })
    const { items, id } = insertPosition(editor.state.draft.items, null, newPosition({ title: 'Montage' }))
    editor.edit((d) => ({ ...d, items }), { select: id })
    expect(editor.state.past).toHaveLength(2)
    editor.undo()
    expect(editor.state.draft.items).toHaveLength(0)
    editor.undo()
    expect(editor.state.draft.subject).toBe('')
    expect(editor.state.dirty).toBe(false)
    editor.redo()
    expect(editor.state.draft.subject).toBe('Bad')
  })

  it('keeps edits made while a save is running', async () => {
    const { editor, patch } = setup()
    const { items, id } = insertPosition([], null, newPosition({ title: 'A', unitPriceCents: 100 }))
    editor.edit((d) => ({ ...d, items }))
    const saving = editor.save()
    editor.edit((d) => ({ ...d, items: updateLine(d.items, id, { quantity: 2 }) }))
    await saving
    expect(editor.state.dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(1600)
    expect(patch).toHaveBeenCalledTimes(2)
    expect(editor.state.dirty).toBe(false)
    expect(editor.state.base.items[0]).toMatchObject({ quantity: 2 })
  })

  it('reports a version conflict and stops autosaving; overwrite keeps my fields on top of the newer version', async () => {
    const { editor, patch, changeOnServer, server } = setup()
    changeOnServer({ projectName: 'von woanders' })
    editor.edit((d) => ({ ...d, subject: 'Mein Betreff' }))
    await vi.advanceTimersByTimeAsync(1600)
    expect(editor.state.error?.kind).toBe('conflict')
    editor.edit((d) => ({ ...d, subject: 'Mein Betreff 2' }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(patch).toHaveBeenCalledTimes(1)
    await editor.overwrite()
    expect(editor.state.error).toBeNull()
    expect(server()).toMatchObject({ subject: 'Mein Betreff 2', projectName: 'von woanders', version: 3 })
  })

  it('reload discards local changes, undo brings them back', async () => {
    const { editor, changeOnServer } = setup()
    changeOnServer({ subject: 'Server' })
    editor.edit((d) => ({ ...d, subject: 'Lokal' }))
    await editor.save()
    await editor.reload()
    expect(editor.state.draft.subject).toBe('Server')
    expect(editor.state.dirty).toBe(false)
    editor.undo()
    expect(editor.state.draft.subject).toBe('Lokal')
  })

  it('a failed save is retried after the next change', async () => {
    const { editor, patch } = setup()
    patch.mockRejectedValueOnce(new ApiError(0, { error: 'network_error', message: 'Der Server ist nicht erreichbar.' }))
    editor.edit((d) => ({ ...d, subject: 'X' }))
    await vi.advanceTimersByTimeAsync(1600)
    expect(editor.state.error).toEqual({ kind: 'failed', message: 'Der Server ist nicht erreichbar.' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(patch).toHaveBeenCalledTimes(1)
    editor.edit((d) => ({ ...d, subject: 'XY' }))
    await vi.advanceTimersByTimeAsync(1600)
    expect(patch).toHaveBeenCalledTimes(2)
    expect(editor.state.error).toBeNull()
  })
})
