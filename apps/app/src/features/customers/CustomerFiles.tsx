// Files of a customer: upload (button or drag & drop), download, delete. Issued PDFs are read-only (retention).
import { Download, FileImage, FileText, Lock, Paperclip, Trash2, Upload } from 'lucide-react'
import { useQueries } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { api } from '@/api/client'
import { qk, useDocumentList, useFileMutations, useFiles } from '@/api/queries'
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
import { Button } from '@/components/ui/button'
import { formatBytes, formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'

function FileIcon({ file }: { file: FileInfo }) {
  if (file.contentType === 'application/pdf') return <FileText className="size-6" aria-hidden="true" />
  if (file.contentType.startsWith('image/')) return <FileImage className="size-6" aria-hidden="true" />
  return <Paperclip className="size-6" aria-hidden="true" />
}

export function CustomerFiles({ customerId }: { customerId: string }) {
  const owner = { kind: 'customer' as const, id: customerId }
  const files = useFiles(owner)
  const { upload, remove } = useFileMutations(owner)
  const input = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [deleting, setDeleting] = useState<FileInfo | null>(null)
  // Issued PDFs belong to their document; they are shown here too (read-only, kept for retention).
  const documents = useDocumentList({ customerId })
  const issuedDocs = (documents.data?.pages.flatMap((p) => p.items) ?? []).filter((d) => d.issuedAt)
  const issuedFiles = useQueries({
    queries: issuedDocs.map((d) => ({
      queryKey: qk.files.of({ kind: 'document', id: d.id }),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.get<{ items: FileInfo[] }>(`/api/documents/${encodeURIComponent(d.id)}/files`, undefined, signal),
    })),
  })
  const issuedItems = issuedFiles.flatMap((q) => q.data?.items.filter((f) => f.kind === 'issued_pdf') ?? [])
  const items = [...(files.data?.items ?? []), ...issuedItems].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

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
    <section aria-label="Dateien" className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2">
        <span className="sec">Dateien</span>
        <span className="flex-1" />
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => void uploadAll(e.target.files).finally(() => (e.target.value = ''))}
          aria-label="Dateien auswählen"
        />
        <Button size="sm" disabled={upload.isPending} onClick={() => input.current?.click()}>
          <Upload aria-hidden="true" />
          {upload.isPending ? 'Lädt hoch …' : 'Hochladen'}
        </Button>
      </div>
      <div
        className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5"
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          void uploadAll(e.dataTransfer.files)
        }}
      >
        {items.map((file) => {
          const issued = file.kind === 'issued_pdf'
          return (
            <div key={file.id} className="file" data-file-id={file.id}>
              <div
                className={cn(
                  'th',
                  file.contentType === 'application/pdf' && 'bg-[#F4EEEE] text-danger',
                  file.contentType.startsWith('image/') && 'bg-info-soft text-info',
                )}
              >
                <FileIcon file={file} />
              </div>
              <div className="truncate text-[12.5px] font-semibold" title={file.filename}>
                {file.filename}
              </div>
              <div className="say flex items-center gap-1.5">
                {issued && (
                  <span className="tag h-[18px]" title="Ausgestelltes PDF – bleibt zur Aufbewahrung erhalten">
                    <Lock className="mr-1 size-3" aria-hidden="true" />
                    ausgestellt
                  </span>
                )}
                <span className="truncate">
                  {formatDate(file.createdAt.slice(0, 10))} · {formatBytes(file.sizeBytes)}
                </span>
              </div>
              <div className="flex gap-1">
                <Button asChild variant="ghost" size="sm">
                  <a
                    href={file.downloadPath}
                    target="_blank"
                    rel="noopener"
                    download={file.contentType.startsWith('image/') || file.contentType === 'application/pdf' ? undefined : file.filename}
                  >
                    <Download aria-hidden="true" />
                    Öffnen
                  </a>
                </Button>
                {!issued && (
                  <Button
                    variant="destructive-ghost"
                    size="icon-sm"
                    aria-label={`${file.filename} löschen`}
                    onClick={() => setDeleting(file)}
                  >
                    <Trash2 />
                  </Button>
                )}
              </div>
            </div>
          )
        })}
        <button
          type="button"
          className={cn(
            'file items-center justify-center border-dashed bg-white text-center text-ink-3',
            dragOver && 'border-brand bg-brand-softer',
          )}
          onClick={() => input.current?.click()}
        >
          <Upload className="size-5" aria-hidden="true" />
          <span className="text-[12.5px]">Dateien hierher ziehen</span>
        </button>
      </div>
      <div className="say">
        Ausgestellte Rechnungen liegen hier automatisch und können nicht gelöscht werden. Erlaubt: PDF, Bilder, Text, E-Mail, ZIP, Office.
      </div>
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
