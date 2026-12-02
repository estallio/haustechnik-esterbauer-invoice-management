// Document tab: the editor (drafts and everything not issued) or the read-only view of an issued document, which
// admins can open for editing anyway.
import { useEffect } from 'react'
import { isApiError } from '@/api/client'
import { useDocument } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { DocumentView } from '@/features/documents/DocumentView'
import { workspaceStore } from '@/workspace/store'
import { useTab } from '@/workspace/TabContext'
import { EditorContext, EditorLiveContext } from './context'
import { DocumentEditor } from './DocumentEditor'
import { editorFor, useEditorState } from './editorStore'
import type { EditorController } from './editorStore'
import { useLiveView } from './live'

export function DocumentTab({ id }: { id: string }) {
  const { tabId } = useTab()
  const query = useDocument(id)
  const editor = query.data ? editorFor(query.data) : undefined

  // Newer version from elsewhere (status in the list, issue): taken over when there are no local changes.
  useEffect(() => {
    if (editor && query.data) editor.adopt(query.data)
  }, [editor, query.data])

  if (!editor) {
    if (query.isLoading) return <div className="p-6 text-ink-3">Beleg wird geladen …</div>
    const notFound = isApiError(query.error) && query.error.status === 404
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <div className="h text-lg">{notFound ? 'Diesen Beleg gibt es nicht mehr.' : 'Der Beleg konnte nicht geladen werden.'}</div>
        <div className="say">{notFound ? 'Er wurde gelöscht oder der Link ist falsch.' : 'Bitte später noch einmal versuchen.'}</div>
        <Button onClick={() => workspaceStore.getState().closeTab(tabId)}>Tab schließen</Button>
      </div>
    )
  }
  return <EditorOrView editor={editor} />
}

function EditorOrView({ editor }: { editor: EditorController }) {
  const issued = useEditorState(editor, (s) => s.base.issuedAt !== null)
  const unlocked = useEditorState(editor, (s) => s.unlocked)
  if (issued && !unlocked) return <DocumentView id={editor.id} onUnlock={() => editor.setView({ unlocked: true })} />
  return (
    <EditorContext.Provider value={editor}>
      <LiveEditor editor={editor} />
    </EditorContext.Provider>
  )
}

function LiveEditor({ editor }: { editor: EditorController }) {
  const live = useLiveView(editor)
  return (
    <EditorLiveContext.Provider value={live}>
      <DocumentEditor />
    </EditorLiveContext.Provider>
  )
}
