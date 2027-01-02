// Read-only view of a document (issued invoices): positions, totals, checks. Admins can open it for editing anyway.
import { calculateDocumentTotals, formatPercent, formatQuantity, unitText } from '@hte/shared'
import { ArrowRightToLine, Copy, Eye, FileDown, Lock, Mail, Pencil, Trash2, User } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { isApiError } from '@/api/client'
import { useDocument, useMe } from '@/api/queries'
import type { StoredDocument } from '@/api/types'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDate, formatDateOf, formatDateTime, formatMoney } from '@/lib/format'
import { useTab } from '@/workspace/TabContext'
import { WorkspaceLink } from '@/workspace/links'
import { workspaceStore } from '@/workspace/store'
import { DeleteDocumentsDialog, documentTabTitle, useDocumentActions } from './actions'
import { ChecksList } from './ChecksList'
import { openSendMailDialog } from './SendMailDialog'
import { DocumentStatus, Totals, TypeTag, docTitle, previewUrl, servicePeriodText } from './common'
import { PAGE_SCROLL_CLASS, usePageScroll } from '@/components/PageScroll'

export function DocumentView({ id, onUnlock }: { id: string; onUnlock?: () => void }) {
  const scrollRef = usePageScroll()
  const { tabId } = useTab()
  const query = useDocument(id)
  const actions = useDocumentActions()
  const [deleting, setDeleting] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const me = useMe()
  const doc = query.data?.document

  useEffect(() => {
    if (doc) workspaceStore.getState().setTitle(tabId, documentTabTitle(doc))
  }, [doc, tabId])

  if (query.isLoading) return <div className="p-6 text-ink-3">Beleg wird geladen …</div>
  if (!doc) {
    const notFound = isApiError(query.error) && query.error.status === 404
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <div className="h text-lg">{notFound ? 'Diesen Beleg gibt es nicht mehr.' : 'Der Beleg konnte nicht geladen werden.'}</div>
        <div className="say">{notFound ? 'Er wurde gelöscht oder der Link ist falsch.' : 'Bitte später noch einmal versuchen.'}</div>
        <Button onClick={() => workspaceStore.getState().closeTab(tabId)}>Tab schließen</Button>
      </div>
    )
  }

  const checks = query.data?.checks ?? []
  return (
    <div ref={scrollRef} className={PAGE_SCROLL_CLASS}>
      <div className="ph pb-2">
        <div className="min-w-[260px] flex-1">
          <div className="say flex items-center gap-2">
            <TypeTag type={doc.type} />
            <span>
              {doc.number ?? 'ohne Nummer'} · {formatDate(doc.date)}
            </span>
            <DocumentStatus doc={doc} />
            {doc.issuedAt && (
              <span className="tag">
                <Lock className="mr-1 size-3" aria-hidden="true" />
                ausgestellt {formatDateOf(doc.issuedAt)}
              </span>
            )}
          </div>
          <h1 className="mt-1">{docTitle(doc)}</h1>
        </div>
        {onUnlock && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <Button disabled={me.data?.role !== 'admin'} onClick={() => setUnlocking(true)}>
                  <Pencil aria-hidden="true" />
                  Trotzdem bearbeiten
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {me.data?.role === 'admin'
                ? 'Ausgestellt – Änderungen ändern das fixierte PDF nicht.'
                : 'Ausgestellte Belege können nur Administratoren bearbeiten.'}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className="cb" role="toolbar" aria-label="Befehle für den Beleg" data-sticky>
        <span className="ctx">{doc.type === 'OFFER' ? 'Angebot' : 'Rechnung'}</span>
        <button type="button" className="cmd" onClick={() => window.open(previewUrl(doc.id), '_blank', 'noopener')}>
          <Eye />
          PDF-Vorschau
        </button>
        {doc.issuedAt && (
          <a className="cmd" href={`/api/documents/${encodeURIComponent(doc.id)}/pdf`} target="_blank" rel="noopener">
            <FileDown />
            Ausgestelltes PDF
          </a>
        )}
        <button type="button" className="cmd" onClick={() => openSendMailDialog(doc.id)}>
          <Mail />
          Per E-Mail senden
        </button>
        <button type="button" className="cmd" disabled={actions.busy} onClick={() => void actions.duplicate(doc.id)}>
          <Copy />
          Duplizieren
        </button>
        {doc.type === 'OFFER' && (
          <button type="button" className="cmd" disabled={actions.busy} onClick={() => void actions.createInvoice(doc)}>
            <ArrowRightToLine />
            Rechnung erstellen
          </button>
        )}
        {doc.customerId && (
          <WorkspaceLink className="cmd" target={{ page: 'customer', id: doc.customerId }} title={`Kunde · ${doc.customer.name}`}>
            <User />
            Kunde
          </WorkspaceLink>
        )}
        <span className="flex-1" />
        <button type="button" className="cmd danger" onClick={() => setDeleting(true)}>
          <Trash2 />
          Löschen
        </button>
      </div>
      <div className="@container/doc">
        <div className="mx-auto flex max-w-[1040px] flex-col gap-4 px-5 py-4">
          <DocumentHead doc={doc} />
          {checks.some((c) => c.severity !== 'info') && <ChecksList checks={checks} compact />}
          {doc.headerText && <p className="m-0 whitespace-pre-line text-ink-2">{doc.headerText}</p>}
          <Positions doc={doc} />
          <Totals doc={doc} totals={doc.totals} />
          {doc.footerText && <p className="m-0 whitespace-pre-line text-ink-2">{doc.footerText}</p>}
          <div className="say">
            Angelegt {formatDateTime(doc.createdAt)} · geändert {formatDateTime(doc.updatedAt)}
            {doc.issuedAt ? ` · ausgestellt ${formatDateTime(doc.issuedAt)}` : ''}
          </div>
        </div>
      </div>
      <DeleteDocumentsDialog documents={deleting ? [doc] : null} onClose={() => setDeleting(false)} />
      <AlertDialog open={unlocking} onOpenChange={setUnlocking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Ausgestellten Beleg bearbeiten?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 text-ink-2">
                <span>
                  {documentTabTitle(doc).split(' · ')[0]} wurde {doc.issuedAt ? `am ${formatDateTime(doc.issuedAt)} ` : ''}ausgestellt. Das
                  fixierte PDF bleibt unverändert gespeichert – für den Kunden gilt weiterhin dieses PDF.
                </span>
                <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[12.5px]">
                  <li>Änderungen gelten nur für den Beleg in der App; erneutes Ausstellen erzeugt ein weiteres PDF.</li>
                  <li>
                    Nummer ändern oder Löschen braucht eine zusätzliche Bestätigung und wird protokolliert; die Nummer bleibt gesperrt.
                  </li>
                  <li>Bei Fehlern in einer versendeten Rechnung besser stornieren und eine Gutschrift erstellen.</li>
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setUnlocking(false)
                onUnlock?.()
              }}
            >
              Trotzdem bearbeiten
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function DocumentHead({ doc }: { doc: StoredDocument }) {
  return (
    <div className="doc-head grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-6">
      <div className="flex flex-col gap-1">
        <span className="sec">Kunde</span>
        <div className="font-semibold">{doc.customer.name || '—'}</div>
        {doc.customer.address && <div className="whitespace-pre-line text-ink-2">{doc.customer.address}</div>}
        {doc.customer.uid && <div className="say">UID {doc.customer.uid}</div>}
        {doc.site && (
          <div className="say mt-1">
            Standort: {doc.site.name}
            {doc.site.address ? ` · ${doc.site.address.replace(/\n/g, ', ')}` : ''}
          </div>
        )}
      </div>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-[18px] gap-y-1.5">
        <dt className="text-ink-3">Nummer</dt>
        <dd className="m-0">{doc.number ?? (doc.type === 'INVOICE' ? 'wird beim Ausstellen vergeben' : '—')}</dd>
        <dt className="text-ink-3">Datum</dt>
        <dd className="m-0">{formatDate(doc.date)}</dd>
        {doc.type === 'OFFER' ? (
          <>
            <dt className="text-ink-3">Gültig bis</dt>
            <dd className="m-0">{doc.validUntil ? formatDate(doc.validUntil) : '—'}</dd>
          </>
        ) : null}
        <dt className="text-ink-3">Leistung</dt>
        <dd className="m-0">{servicePeriodText(doc.servicePeriod)}</dd>
        {doc.customer.customerNumber && (
          <>
            <dt className="text-ink-3">Kundennr.</dt>
            <dd className="m-0">{doc.customer.customerNumber}</dd>
          </>
        )}
        {doc.projectName && (
          <>
            <dt className="text-ink-3">Projekt</dt>
            <dd className="m-0">{doc.projectName}</dd>
          </>
        )}
      </dl>
    </div>
  )
}

function Positions({ doc }: { doc: StoredDocument }) {
  const totals = useMemo(() => calculateDocumentTotals(doc), [doc])
  const byId = useMemo(() => new Map(totals.positions.map((p) => [p.id, p])), [totals])
  const groupById = useMemo(() => new Map(totals.groups.map((g) => [g.id, g])), [totals])

  if (doc.items.length === 0)
    return <div className="rounded-lg border border-dashed border-line-2 p-6 text-center text-ink-3">Noch keine Positionen.</div>

  // Group sums are shown after the last position of a group.
  const lastOfGroup = new Map<string, string>()
  for (const p of totals.positions) if (p.groupId) lastOfGroup.set(p.groupId, p.id)

  return (
    <div role="table" aria-label="Positionen">
      <div className="pg h" role="row">
        <span role="columnheader">Pos.</span>
        <span role="columnheader">Bezeichnung</span>
        <span className="r wide" role="columnheader">
          Menge
        </span>
        <span className="wide" role="columnheader">
          Einheit
        </span>
        <span className="r wide" role="columnheader">
          Einzelpreis
        </span>
        <span className="r wide" role="columnheader">
          Rabatt
        </span>
        <span className="r" role="columnheader">
          Gesamt
        </span>
      </div>
      {doc.items.map((item) => {
        if (item.type === 'GROUP') {
          const group = groupById.get(item.id)
          return (
            <div key={item.id} className="grp" role="row">
              <span className="nr">{group?.pos}</span>
              <span className="tt">{item.title}</span>
            </div>
          )
        }
        const amounts = byId.get(item.id)
        const groupId = amounts?.groupId
        const group = groupId && lastOfGroup.get(groupId) === item.id ? groupById.get(groupId) : undefined
        return (
          <Fragment key={item.id}>
            <div className="pg" role="row">
              <span className="n">{amounts?.pos}</span>
              <span className="min-w-0">
                <span className="font-semibold">{item.title}</span>
                <span className="compact">
                  {formatQuantity(item.quantity)} {unitText(item.unit, item.quantity)} × {formatMoney(item.unitPriceCents)}
                  {item.discountPercent ? ` −${formatPercent(item.discountPercent)} %` : ''}
                </span>
                {item.text && <span className="zt block">{item.text}</span>}
              </span>
              <span className="r wide">{formatQuantity(item.quantity)}</span>
              <span className="wide text-ink-2">{unitText(item.unit, item.quantity)}</span>
              <span className="r wide">{formatMoney(item.unitPriceCents)}</span>
              <span className="r wide">
                {item.discountPercent ? <span className="disc">−{formatPercent(item.discountPercent)} %</span> : ''}
              </span>
              <span className="r font-semibold">{amounts ? formatMoney(amounts.lineTotalCents) : ''}</span>
            </div>
            {item.alternatives.length > 0 && (
              <div className="altb">
                <div className="altl">
                  <span>Alternativen</span>
                  <span>nicht in der Summe</span>
                </div>
                {item.alternatives.map((alt, index) => {
                  const altAmounts = amounts?.alternatives[index]
                  return (
                    <div key={alt.id} className="pg" role="row">
                      <span className="n">{altAmounts?.letter}</span>
                      <span className="min-w-0">
                        <span className="font-semibold">{alt.title}</span>
                        <span className="compact">
                          {formatQuantity(alt.quantity)} {unitText(alt.unit, alt.quantity)} × {formatMoney(alt.unitPriceCents)}
                        </span>
                        {alt.text && <span className="zt block">{alt.text}</span>}
                      </span>
                      <span className="r wide">{formatQuantity(alt.quantity)}</span>
                      <span className="wide text-ink-2">{unitText(alt.unit, alt.quantity)}</span>
                      <span className="r wide">{formatMoney(alt.unitPriceCents)}</span>
                      <span className="r wide">
                        {alt.discountPercent ? <span className="disc">−{formatPercent(alt.discountPercent)} %</span> : ''}
                      </span>
                      <span className="r">
                        {altAmounts ? formatMoney(altAmounts.lineTotalCents) : ''}
                        {altAmounts && (
                          <span className="block text-[11.5px] text-ink-3">{formatMoney(altAmounts.differenceCents, { sign: true })}</span>
                        )}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
            {group && (
              <div className="gsum">
                Summe {group.pos} {group.title} <b>{formatMoney(group.subtotalCents)}</b>
              </div>
            )}
          </Fragment>
        )
      })}
    </div>
  )
}
