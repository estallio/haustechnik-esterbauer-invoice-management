// U-Vorschau: live PDF preview in the context pane. Fetches `GET …/preview.pdf` after each save (debounced) and shows
// it in the browser's PDF viewer. A preview never issues anything.
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { fetchBlob, isApiError } from '@/api/client'
import { useDocument } from '@/api/queries'
import { Button } from '@/components/ui/button'
import type { EditorController } from '@/features/editor/editorStore'
import { useEditorState } from '@/features/editor/editorStore'
import { useOpenEditor } from '@/features/editor/live'
import { errorMessage } from '@/lib/errors'
import { useDebounced } from '@/lib/useDebounced'
import { previewUrl } from './common'

export function PreviewPane({ documentId }: { documentId: string }) {
  const editor = useOpenEditor(documentId)
  return editor ? <EditorPreview editor={editor} /> : <StoredPreview id={documentId} />
}

function EditorPreview({ editor }: { editor: EditorController }) {
  const version = useEditorState(editor, (s) => s.base.version)
  const pending = useEditorState(editor, (s) => s.dirty || s.saving)
  return <Preview id={editor.id} version={version} pending={pending} />
}

function StoredPreview({ id }: { id: string }) {
  const query = useDocument(id)
  const version = query.data?.document.version
  return version === undefined ? <div className="say px-[18px] py-4">Lädt …</div> : <Preview id={id} version={version} pending={false} />
}

function Preview({ id, version, pending }: { id: string; version: number; pending: boolean }) {
  // A few saves in a row produce one request.
  const settled = useDebounced(version, 600)
  const pdf = useQuery({
    queryKey: ['preview', id, settled],
    queryFn: ({ signal }) => fetchBlob(previewUrl(id), signal),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
    placeholderData: (previous) => previous,
    meta: { silent: true },
  })
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!pdf.data) return
    const next = URL.createObjectURL(pdf.data)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [pdf.data])

  const unreachable = isApiError(pdf.error) && (pdf.error.status === 502 || pdf.error.status === 503 || pdf.error.status === 504)
  useEffect(() => {
    // Development hint only in the console, never in the UI.
    if (unreachable && import.meta.env.DEV) console.info('PDF-Dienst nicht erreichbar – Entwicklung: PORT=3301 pnpm --filter @hte/pdf dev')
  }, [unreachable])
  const updating = pending || settled !== version || pdf.isFetching
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-muted-bg">
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-1.5" role="status">
        {pdf.isError ? (
          <span className="st late">Vorschau nicht verfügbar</span>
        ) : updating ? (
          <span className="st draft">{pending ? 'Wartet auf Speichern …' : 'Wird aktualisiert …'}</span>
        ) : (
          <span className="st ok">Aktuell</span>
        )}
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" aria-label="Vorschau neu laden" onClick={() => void pdf.refetch()}>
          <RefreshCw />
        </Button>
        <Button asChild variant="ghost" size="icon-sm">
          <a href={previewUrl(id)} target="_blank" rel="noopener" aria-label="Vorschau in eigenem Fenster öffnen">
            <ExternalLink />
          </a>
        </Button>
      </div>
      {pdf.isError && (
        <div className="m-3 flex gap-2 rounded-lg border border-[#f0d9a8] bg-warn-soft px-3 py-2.5 text-[12.5px] text-warn">
          <AlertTriangle className="mt-0.5 size-4 flex-none" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <b>{unreachable ? 'Der PDF-Dienst ist nicht erreichbar.' : 'Die Vorschau konnte nicht erstellt werden.'}</b>
            <span>
              {unreachable
                ? 'Bearbeiten und Speichern funktionieren weiter. Vorschau und Ausstellen sind wieder möglich, sobald der PDF-Dienst läuft – bitte später erneut versuchen oder die Administration verständigen.'
                : errorMessage(pdf.error)}
            </span>
          </div>
        </div>
      )}
      {url && !pdf.isError && (
        <iframe
          title="PDF-Vorschau"
          src={`${url}#toolbar=0&navpanes=0&view=FitH`}
          className="min-h-0 flex-1 border-0"
          data-version={settled}
        />
      )}
      {(!url || pdf.isError) && <div className="flex-1" />}
      <div className="say border-t border-line bg-white px-3 py-2">Vorschau des gespeicherten Stands – kein Ausstellen.</div>
    </div>
  )
}
