// Context pane „Details“ for a document: header, totals, counts, checks, files, history. While the document is open in
// the editor everything is live (unsaved changes included); checks jump to their field or row.
import type { Check, DocumentItem } from '@hte/shared'
import { isApiError } from '@/api/client'
import { useDocument, useDocumentMails } from '@/api/queries'
import type { DocumentSummary, StoredDocument } from '@/api/types'
import { LoadError } from '@/components/LoadError'
import { Button } from '@/components/ui/button'
import type { EditorController } from '@/features/editor/editorStore'
import { useEditorState } from '@/features/editor/editorStore'
import { focusCheck, useLiveView, useOpenEditor } from '@/features/editor/live'
import { formatDate, formatDateTime, formatMoney } from '@/lib/format'
import { linkHandlers } from '@/workspace/links'
import { useUi } from '@/workspace/ui'
import { documentTabTitle } from './actions'
import { ChecksList, checksSummary } from './ChecksList'
import { DocumentStatus, Totals, docTitle } from './common'
import { DocumentFiles } from './DocumentFiles'

export function DocumentDetails({ id, showOpen }: { id: string; showOpen: boolean }) {
  const editor = useOpenEditor(id)
  return editor ? <LiveDetails editor={editor} showOpen={showOpen} /> : <StoredDetails id={id} showOpen={showOpen} />
}

function StoredDetails({ id, showOpen }: { id: string; showOpen: boolean }) {
  const query = useDocument(id)
  const doc = query.data?.document
  if (query.isLoading) return <div className="say">Lädt …</div>
  if (!doc) {
    if (isApiError(query.error) && query.error.status === 404) return <div className="say">Beleg nicht gefunden.</div>
    return <LoadError title="Der Beleg konnte nicht geladen werden." query={query} />
  }
  return <Details doc={doc} totals={doc.totals} checks={query.data?.checks ?? []} showOpen={showOpen} />
}

function LiveDetails({ editor, showOpen }: { editor: EditorController; showOpen: boolean }) {
  const view = useLiveView(editor)
  const base = useEditorState(editor, (s) => s.base)
  const draft = useEditorState(editor, (s) => s.draft)
  const savedAt = useEditorState(editor, (s) => s.savedAt)
  const doc = { ...base, ...draft, id: base.id } as StoredDocument
  const totals = { ...view.totals, discountCents: view.totals.documentDiscountCents }
  return (
    <Details
      doc={doc}
      totals={totals}
      checks={view.checks}
      showOpen={showOpen}
      onCheck={(check) => focusCheck(editor, check)}
      savedAt={savedAt}
    />
  )
}

function Details({
  doc,
  totals,
  checks,
  showOpen,
  onCheck,
  savedAt,
}: {
  doc: StoredDocument
  totals: StoredDocument['totals']
  checks: Check[]
  showOpen: boolean
  onCheck?: (check: Check) => void
  savedAt?: number | null
}) {
  const setContextTab = useUi((s) => s.setContextTab)
  const groups = doc.items.filter((i) => i.type === 'GROUP').length
  const positions = doc.items.filter((i): i is Extract<DocumentItem, { type: 'POSITION' }> => i.type === 'POSITION')
  const alternatives = positions.reduce((n, p) => n + p.alternatives.length, 0)
  const counts = [
    groups ? `${groups} ${groups === 1 ? 'Gruppe' : 'Gruppen'}` : null,
    `${positions.length} ${positions.length === 1 ? 'Position' : 'Positionen'}`,
    alternatives ? `${alternatives} ${alternatives === 1 ? 'Alternative' : 'Alternativen'}` : null,
    doc.type === 'OFFER' && doc.validUntil ? `gültig bis ${formatDate(doc.validUntil)}` : null,
  ].filter(Boolean)

  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <div className="say flex flex-wrap items-center gap-x-2">
          <span>
            {doc.type === 'OFFER' ? 'Angebot' : 'Rechnung'} {doc.number ?? '(Entwurf)'}
          </span>
          <DocumentStatus doc={doc} />
        </div>
        <div className="h mt-0.5 text-[17px] leading-[1.3]">{docTitle(doc)}</div>
        <div className="say mt-0.5">
          {doc.customer.name}
          {doc.site ? ` · ${doc.site.name}` : ''}
        </div>
      </div>
      <div className="flex gap-2">
        {showOpen && (
          <Button
            variant="primary"
            className="flex-1"
            {...linkHandlers({ page: 'document', id: doc.id }, { title: documentTabTitle(doc) })}
          >
            Öffnen
          </Button>
        )}
        <Button className={showOpen ? '' : 'flex-1'} onClick={() => setContextTab('preview')}>
          Vorschau
        </Button>
      </div>
      <Totals doc={doc} totals={totals} compact />
      <div className="say">{counts.join(' · ')}</div>
      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div className="sec flex items-center">
          Prüfungen<span className="ml-auto font-normal">{checksSummary(checks)}</span>
        </div>
        <ChecksList checks={checks} onSelect={onCheck} />
      </div>
      <div className="border-t border-line pt-3">
        <DocumentFiles documentId={doc.id} />
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-3">
        <div className="sec">Verlauf</div>
        <SentMails documentId={doc.id} />
        {doc.issuedAt && (
          <div className="text-[12.5px]">
            <span className="st ok" /> Ausgestellt {formatDateTime(doc.issuedAt)}
          </div>
        )}
        <div className="text-[12.5px]">
          <span className="st draft" /> Zuletzt gespeichert {formatDateTime(savedAt ? new Date(savedAt).toISOString() : doc.updatedAt)}
        </div>
        <div className="text-[12.5px]">
          <span className="st draft" /> Angelegt {formatDateTime(doc.createdAt)}
        </div>
      </div>
    </div>
  )
}

/** Mails to the customer with this document: when, to whom, and the PDF that was attached. */
function SentMails({ documentId }: { documentId: string }) {
  const mails = useDocumentMails(documentId)
  return mails.data?.items.map((m) => (
    <div key={m.id} className="text-[12.5px]">
      <span className={m.status === 'failed' ? 'st late' : 'st ok'} />{' '}
      {m.status === 'sent' ? (
        <a href={m.filePath} target="_blank" rel="noopener" className="text-ink" title={`${m.subject}\nAngehängtes PDF öffnen`}>
          Per E-Mail an {m.recipients.join(', ')}
        </a>
      ) : (
        <span title={m.subject}>
          {m.status === 'failed' ? 'E-Mail nicht gesendet' : 'E-Mail wird gesendet'} ({m.recipients.join(', ')})
        </span>
      )}{' '}
      {formatDateTime(m.sentAt)}
      {m.sentBy && <span className="say"> · {m.sentBy}</span>}
      {m.note && <div className="say text-danger">{m.note}</div>}
    </div>
  ))
}

/** Several documents selected: count and sums. */
export function SelectionSummary({ docs }: { docs: DocumentSummary[] }) {
  const net = docs.reduce((sum, d) => sum + d.totals.netCents, 0)
  const gross = docs.reduce((sum, d) => sum + d.totals.grossCents, 0)
  return (
    <div className="flex flex-col gap-3">
      <div className="h text-[17px]">{docs.length} Belege ausgewählt</div>
      <div className="tot">
        <span className="text-ink-3">Netto</span>
        <span className="r">{formatMoney(net)}</span>
        <span className="font-semibold">Brutto</span>
        <span className="r font-semibold">{formatMoney(gross)}</span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">
        {docs.map((d) => (
          <li key={d.id} className="flex gap-2">
            <span className="truncate">
              {d.number ?? 'Entwurf'} · {docTitle(d)}
            </span>
            <span className="tnum ml-auto">{formatMoney(d.totals.netCents)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
