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

describe('EditorController: newer versions from elsewhere', () => {
  it('never moves `base` under local changes – the save reports a conflict instead of overwriting the other change', async () => {
    // Reviewer's scenario: I type in the intro, a colleague saves subject and closing text, the list/query cache hands
    // the newer version to the open editor, then my autosave runs.
    const { editor, patch, changeOnServer, server } = setup()
    editor.edit((d) => ({ ...d, headerText: 'Meine Einleitung' }), { key: 'headerText' })
    changeOnServer({ subject: 'Betreff von Kollegin', footerText: 'Schlusstext von Kollegin' })
    editor.adopt(result(server()))
    expect(editor.state.base.version).toBe(1)
    expect(editor.state.draft.headerText).toBe('Meine Einleitung')
    await vi.advanceTimersByTimeAsync(1600)
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch.mock.calls[0]![1]).toEqual({ headerText: 'Meine Einleitung', version: 1 })
    expect(editor.state.error?.kind).toBe('conflict')
    expect(server()).toMatchObject({ subject: 'Betreff von Kollegin', footerText: 'Schlusstext von Kollegin', version: 2 })
    expect(server().headerText).not.toBe('Meine Einleitung')
    // „Überschreiben“ keeps both: my field on top of the newer version.
    await editor.overwrite()
    expect(server()).toMatchObject({
      subject: 'Betreff von Kollegin',
      footerText: 'Schlusstext von Kollegin',
      headerText: 'Meine Einleitung',
    })
  })

  it('takes a newer version over when there are no local changes', () => {
    const { editor, changeOnServer, server } = setup()
    changeOnServer({ status: 'SENT' })
    editor.adopt(result(server()))
    expect(editor.state).toMatchObject({ dirty: false, base: { version: 2, status: 'SENT' }, draft: { status: 'SENT' } })
  })

  it('refresh takes over the version of a failed issue, so the next save is no conflict', async () => {
    const { editor, load, changeOnServer, server } = setup()
    changeOnServer({}) // number reserved
    changeOnServer({}) // … and released again
    await editor.refresh()
    expect(editor.state.base.version).toBe(3)
    editor.edit((d) => ({ ...d, subject: 'Bad' }))
    expect(await editor.save()).toBe(true)
    expect(server()).toMatchObject({ subject: 'Bad', version: 4 })
    // Server not reachable: nothing changes, nothing is thrown.
    load.mockRejectedValueOnce(new ApiError(0, { error: 'network_error', message: 'offline' }))
    await editor.refresh()
    expect(editor.state).toMatchObject({ base: { version: 4 }, error: null })
  })

  it('ignores a newer version while a save is running or failed', async () => {
    const { editor, patch, changeOnServer, server } = setup()
    patch.mockRejectedValueOnce(new ApiError(0, { error: 'network_error', message: 'offline' }))
    editor.edit((d) => ({ ...d, subject: 'X' }))
    await editor.save()
    expect(editor.state.error?.kind).toBe('failed')
    changeOnServer({ projectName: 'anderswo' })
    editor.adopt(result(server()))
    expect(editor.state.base.version).toBe(1)
  })
})

describe('EditorController: undo after a newer version from elsewhere', () => {
  it('a taken over version ends the undo history – undo never reverts a status or number set elsewhere', async () => {
    const { editor, patch, changeOnServer, server } = setup()
    editor.edit((d) => ({ ...d, subject: 'Bad' }))
    await editor.save()
    editor.edit((d) => ({ ...d, subject: 'Badsanierung' }))
    editor.undo()
    changeOnServer({ status: 'SENT', number: '2026-077', date: '2026-12-05' })
    editor.adopt(result(server()))
    expect(editor.state).toMatchObject({ past: [], future: [] })
    patch.mockClear()
    editor.undo()
    editor.redo()
    await editor.save()
    expect(patch).not.toHaveBeenCalled()
    expect(server()).toMatchObject({ status: 'SENT', number: '2026-077', date: '2026-12-05' })
  })

  it('the own saved version coming back from the query cache keeps the history', async () => {
    const { editor, server } = setup()
    editor.edit((d) => ({ ...d, subject: 'Bad' }))
    await editor.save()
    editor.adopt(result(server()))
    editor.undo()
    expect(editor.state.draft.subject).toBe('')
  })

  it('undo after „Überschreiben“ takes back only my fields', async () => {
    const { editor, changeOnServer, server } = setup()
    editor.edit((d) => ({ ...d, headline: 'Früher' }))
    editor.edit((d) => ({ ...d, subject: 'Mein Betreff' }))
    changeOnServer({ status: 'SENT', projectName: 'von woanders' })
    await editor.save()
    await editor.overwrite()
    editor.undo()
    await editor.save()
    expect(server()).toMatchObject({ status: 'SENT', projectName: 'von woanders', subject: '' })
    expect(editor.state.past).toHaveLength(0)
  })

  it('undo after „Neu laden“ brings back only my fields', async () => {
    const { editor, changeOnServer, server } = setup()
    editor.edit((d) => ({ ...d, subject: 'Mein Betreff' }))
    changeOnServer({ status: 'SENT', projectName: 'von woanders' })
    await editor.save()
    await editor.reload()
    editor.undo()
    await editor.save()
    expect(server()).toMatchObject({ status: 'SENT', projectName: 'von woanders', subject: 'Mein Betreff' })
  })
})

describe('EditorController: undo, failed saves and edits without a change', () => {
  it('undo back to the saved state settles a failed save', async () => {
    const { editor, patch } = setup()
    patch.mockRejectedValueOnce(new ApiError(0, { error: 'network_error', message: 'offline' }))
    editor.edit((d) => ({ ...d, subject: 'X' }))
    await editor.save()
    expect(editor.state.error?.kind).toBe('failed')
    editor.undo()
    expect(editor.state).toMatchObject({ dirty: false, error: null })
    expect(editor.pending).toBe(false)
    // Redo: unsaved again, saved by the autosave.
    editor.redo()
    await vi.advanceTimersByTimeAsync(1600)
    expect(editor.state).toMatchObject({ dirty: false, error: null, base: { subject: 'X' } })
  })

  it('an edit that changes nothing keeps redo and adds no undo step', () => {
    const { editor } = setup()
    editor.edit((d) => ({ ...d, subject: 'neu' }))
    editor.undo()
    editor.edit((d) => ({ ...d, discountPercent: d.discountPercent, items: [...d.items] }), { select: 'x' })
    expect(editor.state.past).toHaveLength(0)
    expect(editor.state.future).toHaveLength(1)
    expect(editor.state.selectedId).toBe('x')
    editor.redo()
    expect(editor.state.draft.subject).toBe('neu')
  })
})
