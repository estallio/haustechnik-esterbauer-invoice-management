// Files of a document in the context pane: attachments (upload, open, delete) and the issued PDFs (read-only).
import { FileImage, FileText, Lock, Paperclip, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useFileMutations, useFiles } from '@/api/queries'
import type { FileInfo } from '@/api/types'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { LoadError, loadFailed } from '@/components/LoadError'
import { Button } from '@/components/ui/button'
import { formatBytes, formatDateOf } from '@/lib/format'
import { cn } from '@/lib/utils'

function Icon({ file }: { file: FileInfo }) {
  if (file.kind === 'issued_pdf') return <Lock className="size-4 flex-none text-danger" aria-hidden="true" />
  if (file.contentType === 'application/pdf') return <FileText className="size-4 flex-none text-danger" aria-hidden="true" />
  if (file.contentType.startsWith('image/')) return <FileImage className="size-4 flex-none text-info" aria-hidden="true" />
  return <Paperclip className="size-4 flex-none text-ink-3" aria-hidden="true" />
}

export function DocumentFiles({ documentId }: { documentId: string }) {
  const owner = { kind: 'document' as const, id: documentId }
  const files = useFiles(owner)
  const { upload, remove } = useFileMutations(owner)
  const input = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [deleting, setDeleting] = useState<FileInfo | null>(null)
  const items = [...(files.data?.items ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const uploadAll = async (list: FileList | null) => {
    for (const file of Array.from(list ?? [])) {
      try {
        await upload.mutateAsync(file)
      } catch {
        // toast by the mutation cache
      }
    }
  }

  return (
    <section
      aria-label="Dateien des Belegs"
      className={cn('flex flex-col gap-1.5 rounded-lg', dragOver && 'bg-brand-softer outline-2 outline-brand outline-dashed')}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDragOver(false)
        void uploadAll(e.dataTransfer.files)
      }}
    >
      <div className="sec flex items-center">
        Dateien{items.length ? ` ${items.length}` : ''}
        <span className="flex-1" />
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label="Dateien auswählen"
          onChange={(e) => void uploadAll(e.target.files).finally(() => (e.target.value = ''))}
        />
        <Button variant="ghost" size="sm" disabled={upload.isPending} onClick={() => input.current?.click()}>
          <Upload aria-hidden="true" />
          {upload.isPending ? 'Lädt hoch …' : 'Hochladen'}
        </Button>
      </div>
      {files.isLoading && <div className="say">Lädt …</div>}
      {loadFailed(files) && <LoadError title="Die Dateien konnten nicht geladen werden." query={files} />}
      {files.data && items.length === 0 && <div className="say">Keine Dateien. Anhänge hierher ziehen (Pläne, Fotos, Lieferscheine).</div>}
      <ul className="m-0 flex list-none flex-col p-0">
        {items.map((file) => (
          <li key={file.id} className="group flex items-center gap-2 rounded-md px-1 py-1 hover:bg-hover" data-file-id={file.id}>
            <Icon file={file} />
            <a
              className="min-w-0 flex-1 text-ink no-underline"
              href={file.downloadPath}
              target="_blank"
              rel="noopener"
              download={file.contentType.startsWith('image/') || file.contentType === 'application/pdf' ? undefined : file.filename}
              title={file.kind === 'issued_pdf' ? 'Ausgestelltes PDF – bleibt zur Aufbewahrung erhalten' : file.filename}
            >
              <span className="block truncate text-[12.5px]">{file.filename}</span>
              <span className="say block text-[11.5px]">
                {file.kind === 'issued_pdf' ? 'ausgestellt · ' : ''}
                {formatDateOf(file.createdAt)} · {formatBytes(file.sizeBytes)}
              </span>
            </a>
            {file.kind !== 'issued_pdf' && (
              <Button
                variant="destructive-ghost"
                size="icon-xs"
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                aria-label={`${file.filename} löschen`}
                onClick={() => setDeleting(file)}
              >
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
      </ul>
      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Datei löschen?</AlertDialogTitle>
            <AlertDialogDescription>{deleting?.filename} wird endgültig gelöscht.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(e) => {
                e.preventDefault()
                if (deleting) remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })
              }}
            >
              Löschen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
