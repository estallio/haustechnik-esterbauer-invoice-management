// Actions of the editor's header that work on the saved document, and the conflict dialog.
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import type { DocumentResult, DocumentUpdateInput } from '@/api/types'
import { fakeApi, json, renderInTab } from '@/testKit'
import { workspaceStore } from '@/workspace/store'
import { EditorContext, EditorLiveContext } from './context'
import { DocumentEditor } from './DocumentEditor'
import { EditorController } from './editorStore'
import { result, storedDocument } from './fixtures'
import { useLiveView } from './live'

const offline = () => new ApiError(0, { error: 'network_error', message: 'Der Server ist nicht erreichbar.' })

function setup() {
  const { requests } = fakeApi(({ method }) => (method === 'POST' ? json(result(storedDocument({ id: 'copy' }))) : undefined))
  const tabId = workspaceStore.getState().openTab({ page: 'document', id: 'doc-1' })
  const doc = storedDocument()
  const patch = vi.fn(async (_id: string, { version, ...fields }: DocumentUpdateInput): Promise<DocumentResult> => {
    return result({ ...doc, ...fields, version: version + 1 } as typeof doc)
  })
  const load = vi.fn(async () => result({ ...doc, version: 5, projectName: 'von woanders' }))
  const editor = new EditorController(result(doc), { patch, load, autosaveMs: 600_000 })
  const Live = () => (
    <EditorLiveContext.Provider value={useLiveView(editor)}>
      <DocumentEditor />
    </EditorLiveContext.Provider>
  )
  renderInTab(
    <EditorContext.Provider value={editor}>
      <Live />
    </EditorContext.Provider>,
    { tabId },
  )
  act(() => editor.edit((d) => ({ ...d, subject: 'Geändert' })))
  return { editor, patch, load, requests }
}

const choose = async (item: string) => {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Weitere Aktionen' }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

let open: ReturnType<typeof vi.spyOn>
let clicked: string[]
beforeEach(() => {
  workspaceStore.getState().reset()
  open = vi.spyOn(window, 'open').mockReturnValue(null)
  clicked = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.getAttribute('href')!)
  })
  vi.spyOn(toast, 'error').mockReturnValue('')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('preview, download and copy use the saved document', () => {
  const cases: [string, (requests: string[]) => boolean][] = [
    ['PDF-Vorschau öffnen', () => open.mock.calls.length > 0],
    ['Vorschau-PDF herunterladen', () => clicked.length > 0],
    ['Duplizieren', (requests) => requests.includes('POST /api/documents/doc-1/duplicate')],
  ]

  it.each(cases)('„%s“ saves first', async (item, happened) => {
    const { editor, patch, requests } = setup()
    await choose(item)
    await waitFor(() => expect(happened(requests)).toBe(true))
    expect(patch).toHaveBeenCalledTimes(1)
    expect(editor.state.dirty).toBe(false)
    if (clicked.length) expect(clicked).toEqual(['/api/documents/doc-1/preview.pdf?download=true'])
  })

  it.each(cases)('„%s“ does nothing and says so when saving fails', async (item, happened) => {
    const { patch, requests } = setup()
    patch.mockRejectedValue(offline())
    await choose(item)
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error).mock.lastCall![0]).toMatch(/^Nicht ausgeführt/)
    expect(happened(requests)).toBe(false)
  })
})

describe('conflict dialog', () => {
  it('stays open and says why when the latest version cannot be loaded', async () => {
    const { editor, patch, load } = setup()
    patch.mockRejectedValueOnce(new ApiError(409, { error: 'version_conflict', message: 'geändert' }))
    await act(() => editor.save())
    const user = userEvent.setup()
    for (const button of ['Neu laden', 'Überschreiben']) {
      load.mockRejectedValueOnce(offline())
      await user.click(screen.getByRole('button', { name: button }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Der Server ist nicht erreichbar.')
      expect(editor.state.draft.subject).toBe('Geändert')
    }
    await user.click(screen.getByRole('button', { name: 'Überschreiben' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(editor.state.base).toMatchObject({ subject: 'Geändert', version: 6 })
  })
})
