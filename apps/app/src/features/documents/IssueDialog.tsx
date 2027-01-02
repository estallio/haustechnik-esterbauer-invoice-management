// UA-Ausstellen: issue an invoice – save pending changes, show the checks (errors block, warnings are shown), issue,
// then show the number and the frozen PDF.
import { formatDate } from '@hte/shared'
import { CheckCircle2, Download, ExternalLink, Lock, Mail } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api, isApiError } from '@/api/client'
import { useIssueDocument } from '@/api/queries'
import type { IssueResult } from '@/api/queries'
import type { Check, DocumentChecksResult } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getEditor } from '@/features/editor/editorStore'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { ChecksList } from './ChecksList'
import { openSendMailDialog } from './SendMailDialog'

const store = createStore<{ id: string | null }>()(() => ({ id: null }))
export const openIssueDialog = (id: string) => store.setState({ id })
const close = () => store.setState({ id: null })

export function IssueDialog() {
  const id = useStore(store, (s) => s.id)
  return id ? <IssueDialogBody key={id} id={id} /> : null
}

type Phase =
  | { kind: 'saving' }
  | { kind: 'ready'; checks: Check[]; issuable: boolean; version: number }
  | { kind: 'failed'; message: string }
  | { kind: 'done'; result: IssueResult }

function IssueDialogBody({ id }: { id: string }) {
  const issue = useIssueDocument()
  const [phase, setPhase] = useState<Phase>({ kind: 'saving' })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const editor = getEditor(id)
      if (editor && !(await editor.flush())) {
        if (!cancelled) setPhase({ kind: 'failed', message: 'Die Änderungen konnten nicht gespeichert werden. Bitte zuerst speichern.' })
        return
      }
      try {
        const [result, doc] = await Promise.all([
          api.get<DocumentChecksResult>(`/api/documents/${encodeURIComponent(id)}/checks`),
          api.get<{ document: { version: number } }>(`/api/documents/${encodeURIComponent(id)}`),
        ])
        if (!cancelled) setPhase({ kind: 'ready', checks: result.checks, issuable: result.issuable, version: doc.document.version })
      } catch (error) {
        if (!cancelled) setPhase({ kind: 'failed', message: errorMessage(error) })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id])

  const run = async (version: number) => {
    try {
      const result = await issue.mutateAsync({ id, version })
      getEditor(id)?.adopt({ document: result.document, checks: result.checks })
      setPhase({ kind: 'done', result })
    } catch (error) {
      if (isApiError(error) && error.code === 'issue_blocked') setPhase({ kind: 'ready', checks: error.checks, issuable: false, version })
      else {
        // A failed issue may leave a newer version (and a number) – without it the next save would be a conflict.
        await getEditor(id)?.refresh()
        setPhase({ kind: 'failed', message: errorMessage(error) })
      }
    }
  }

  const relevant = phase.kind === 'ready' ? phase.checks.filter((c) => c.severity !== 'info') : []
  return (
    <Dialog open onOpenChange={(open) => !open && !issue.isPending && close()}>
      <DialogContent className="sm:max-w-[560px]">
        {phase.kind === 'done' ? (
          <Done result={phase.result} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="h text-lg">Rechnung ausstellen</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-col gap-1.5 text-ink-2">
                  <span>
                    Das endgültige PDF wird erzeugt und unveränderbar gespeichert. Die Rechnung bekommt die nächste Rechnungsnummer (falls
                    noch keine gesetzt ist) und den Status „Wartet auf Zahlung“.
                  </span>
                  <span className="say">Liegt das Rechnungsdatum vor heute, wird es auf das Ausstellungsdatum gesetzt.</span>
                </div>
              </DialogDescription>
            </DialogHeader>
            {phase.kind === 'saving' && <div className="say">Speichert und prüft …</div>}
            {phase.kind === 'failed' && <div className="rounded-md bg-danger-soft px-3 py-2 text-danger">{phase.message}</div>}
            {phase.kind === 'ready' && (
              <div className="flex flex-col gap-2">
                <div className="sec">Prüfungen</div>
                {relevant.length > 0 ? <ChecksList checks={relevant} /> : <div className="say text-ok">Keine Fehler oder Warnungen.</div>}
                {!phase.issuable && <div className="say text-danger">Fehler verhindern das Ausstellen – bitte zuerst beheben.</div>}
              </div>
            )}
            <DialogFooter>
              <Button onClick={close} disabled={issue.isPending}>
                Abbrechen
              </Button>
              <Button
                variant="primary"
                disabled={phase.kind !== 'ready' || !phase.issuable || issue.isPending}
                onClick={() => phase.kind === 'ready' && void run(phase.version)}
              >
                <Lock aria-hidden="true" />
                {issue.isPending ? 'Stellt aus …' : 'Rechnung ausstellen'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Done({ result }: { result: IssueResult }) {
  const doc = result.document
  const hints = result.checks.filter((c) => c.code === 'DATE_SET_TO_ISSUE_DATE')
  const pdf = `/api/documents/${encodeURIComponent(doc.id)}/pdf`
  return (
    <>
      <DialogHeader>
        <DialogTitle className="h flex items-center gap-2 text-lg">
          <CheckCircle2 className="size-5 text-ok" aria-hidden="true" />
          Rechnung {doc.number} ausgestellt
        </DialogTitle>
        <DialogDescription>
          Datum {formatDate(doc.date)} · PDF fixiert ({result.file.filename}, {formatBytes(result.file.sizeBytes)}). Es liegt bei den
          Dateien des Belegs und bleibt zur Aufbewahrung erhalten.
        </DialogDescription>
      </DialogHeader>
      {hints.length > 0 && <ChecksList checks={hints} />}
      <DialogFooter>
        <Button asChild>
          <a href={`${pdf}?download=true`} download>
            <Download aria-hidden="true" />
            Herunterladen
          </a>
        </Button>
        <Button asChild variant="primary">
          <a href={pdf} target="_blank" rel="noopener">
            <ExternalLink aria-hidden="true" />
            PDF öffnen
          </a>
        </Button>
        <Button
          onClick={() => {
            close()
            openSendMailDialog(doc.id)
          }}
        >
          <Mail aria-hidden="true" />
          Per E-Mail senden
        </Button>
        <Button onClick={close}>Schließen</Button>
      </DialogFooter>
    </>
  )
}
