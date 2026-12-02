// Document actions shared by the list, the document tab, the customer tab and the command palette.
import { useState } from 'react'
import { toast } from 'sonner'
import { isApiError } from '@/api/client'
import { useConvertOffer, useCreateDocument, useDeleteDocument, useDuplicateDocument, useMe } from '@/api/queries'
import type { Check, DocumentSummary, DocumentType } from '@/api/types'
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
import { documentName, shortName } from '@/lib/format'
import { workspaceStore } from '@/workspace/store'

/** Tab title of a document: „Angebot 2026-018 · Berger“. */
export function documentTabTitle(doc: { type: DocumentType; number: string | null; customer: { name: string } }): string {
  const name = shortName(doc.customer.name)
  const base = doc.number ? documentName(doc) : `${doc.type === 'OFFER' ? 'Angebot' : 'Rechnung'} (Entwurf)`
  return name ? `${base} · ${name}` : base
}

export function useDocumentActions() {
  const create = useCreateDocument()
  const duplicate = useDuplicateDocument()
  const convert = useConvertOffer()

  const open = (doc: Parameters<typeof documentTabTitle>[0] & { id: string }) =>
    workspaceStore.getState().openTab({ page: 'document', id: doc.id }, { title: documentTabTitle(doc) })

  return {
    busy: create.isPending || duplicate.isPending || convert.isPending,
    /** New draft (offer gets its number now, invoice when issued) – opens it in a tab. */
    async createNew(type: DocumentType, link: { customerId?: string; siteId?: string } = {}) {
      try {
        const { document } = await create.mutateAsync({ type, ...link })
        open(document)
        toast.success(type === 'OFFER' ? `Angebot ${document.number ?? ''} angelegt` : 'Rechnungsentwurf angelegt')
      } catch {
        // toast by the mutation cache
      }
    },
    async duplicate(id: string) {
      try {
        const { document } = await duplicate.mutateAsync(id)
        open(document)
        toast.success(`Kopie angelegt: ${documentTabTitle(document)}`)
      } catch {
        // toast by the mutation cache
      }
    },
    /** Offer → invoice draft (keeps the positions; alternatives are chosen in the editor, phase 2). */
    async createInvoice(offer: { id: string; number: string | null }) {
      try {
        const { invoice } = await convert.mutateAsync(offer.id)
        open(invoice)
        toast.success(`Rechnungsentwurf aus Angebot ${offer.number ?? ''} erstellt`)
      } catch {
        // toast by the mutation cache
      }
    },
  }
}

type DeletableDocument = Pick<DocumentSummary, 'id' | 'type' | 'number' | 'customer' | 'subject'>

/** Confirmation for deleting documents (permanently). Issued invoices need a second, explicit confirmation (admins). */
export function DeleteDocumentsDialog({
  documents,
  onClose,
}: {
  documents: DeletableDocument[] | null
  onClose: (deletedIds: string[]) => void
}) {
  const remove = useDeleteDocument()
  const me = useMe()
  const [issued, setIssued] = useState<{ doc: DeletableDocument; checks: Check[] }[] | null>(null)
  const [deleted, setDeleted] = useState<string[]>([])

  const finish = (ids: string[]) => {
    setIssued(null)
    setDeleted([])
    if (ids.length > 0) {
      const tabs = workspaceStore.getState().tabs.filter((t) => t.target.page === 'document' && ids.includes(t.target.id))
      workspaceStore.getState().closeTabs(tabs.map((t) => t.id))
    }
    onClose(ids)
  }

  const run = async (docs: DeletableDocument[], confirm: boolean) => {
    const done: string[] = [...deleted]
    const needsConfirm: { doc: DeletableDocument; checks: Check[] }[] = []
    const notes: string[] = []
    for (const doc of docs) {
      try {
        const result = await remove.mutateAsync({ id: doc.id, confirm })
        done.push(doc.id)
        for (const check of result.checks) if (check.severity !== 'info' || check.code === 'NUMBER_FREED') notes.push(check.message)
      } catch (error) {
        if (isApiError(error) && error.code === 'confirmation_required') needsConfirm.push({ doc, checks: error.checks })
        else toast.error(`${documentName(doc)}: ${isApiError(error) ? error.message : 'Löschen fehlgeschlagen.'}`)
      }
    }
    if (done.length > deleted.length) {
      const count = done.length - deleted.length
      toast.success(
        count === 1 ? 'Beleg gelöscht' : `${count} Belege gelöscht`,
        notes.length ? { description: notes.join(' ') } : undefined,
      )
    }
    if (needsConfirm.length > 0) {
      setDeleted(done)
      setIssued(needsConfirm)
    } else finish(done)
  }

  const open = documents !== null && documents.length > 0
  const isAdmin = me.data?.role === 'admin'

  if (issued) {
    return (
      <AlertDialog open onOpenChange={(o) => !o && finish(deleted)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Ausgestellte Rechnung löschen?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 text-ink-2">
                {issued.map(({ doc, checks }) => (
                  <div key={doc.id}>
                    <b>{documentName(doc)}</b>
                    {checks.map((c) => (
                      <div key={c.code} className="say">
                        {c.message}
                      </div>
                    ))}
                  </div>
                ))}
                {isAdmin ? (
                  <div className="say">
                    Die Nummer bleibt gesperrt, das PDF bleibt zur Aufbewahrung erhalten, der Vorgang wird protokolliert.
                  </div>
                ) : (
                  <div className="say text-danger">Nur Administratoren dürfen ausgestellte Rechnungen löschen.</div>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            {isAdmin && (
              <AlertDialogAction
                variant="destructive"
                onClick={(e) => {
                  e.preventDefault()
                  void run(
                    issued.map((i) => i.doc),
                    true,
                  )
                }}
              >
                Trotzdem endgültig löschen
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )
  }

  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && finish([])}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {documents?.length === 1 ? 'Beleg endgültig löschen?' : `${documents?.length ?? 0} Belege endgültig löschen?`}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-1 text-ink-2">
              {documents?.slice(0, 8).map((doc) => (
                <div key={doc.id}>
                  <b className="font-semibold">{documentName(doc)}</b>
                  {doc.subject || doc.customer.name ? <span className="text-ink-3"> · {doc.subject || doc.customer.name}</span> : null}
                </div>
              ))}
              {(documents?.length ?? 0) > 8 && <div className="say">… und {documents!.length - 8} weitere</div>}
              <div className="say mt-2">Löschen ist endgültig. Hochgeladene Dateien des Belegs werden mitgelöscht.</div>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Abbrechen</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isPending}
            onClick={(e) => {
              e.preventDefault()
              if (documents) void run(documents, false)
            }}
          >
            Endgültig löschen
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
