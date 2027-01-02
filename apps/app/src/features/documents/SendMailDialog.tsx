// „Per E-Mail senden“: the frozen PDF of an offer or invoice goes to the customer. Saves pending changes, shows
// recipient, subject and text for checking, and sends only on the button. Not issued (or changed since): issue first.
import { CheckCircle2, Eye, Mail, Paperclip } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api } from '@/api/client'
import { useDocumentMailMutations, useIssueDocument, useMe } from '@/api/queries'
import type { DocumentMail, DocumentMailDraft, StoredDocument } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { getEditor } from '@/features/editor/editorStore'
import { errorMessage } from '@/lib/errors'
import { workspaceStore } from '@/workspace/store'
import { previewUrl } from './common'
import { openIssueDialog } from './IssueDialog'

const store = createStore<{ id: string | null }>()(() => ({ id: null }))
export const openSendMailDialog = (id: string) => store.setState({ id })
const close = () => store.setState({ id: null })

export function SendMailDialog() {
  const id = useStore(store, (s) => s.id)
  return id ? <Body key={id} id={id} /> : null
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; type: StoredDocument['type']; draft: DocumentMailDraft }
  | { kind: 'sent'; mail: DocumentMail }

const splitAddresses = (text: string) =>
  text
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter(Boolean)

function Body({ id }: { id: string }) {
  const me = useMe()
  const issue = useIssueDocument()
  const { send } = useDocumentMailMutations(id)
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [values, setValues] = useState({ recipients: '', subject: '', text: '', copyToOffice: true })
  const [error, setError] = useState<string | null>(null)
  const busy = send.isPending || issue.isPending

  const load = useCallback(async () => {
    const editor = getEditor(id)
    if (editor && !(await editor.flush())) {
      return setPhase({ kind: 'failed', message: 'Die Änderungen konnten nicht gespeichert werden. Bitte zuerst speichern.' })
    }
    try {
      const path = `/api/documents/${encodeURIComponent(id)}`
      const [{ document }, draft] = await Promise.all([
        api.get<{ document: StoredDocument }>(path),
        api.get<DocumentMailDraft>(`${path}/mail-draft`),
      ])
      setValues({ recipients: draft.recipients.join(', '), subject: draft.subject, text: draft.text, copyToOffice: true })
      setPhase({ kind: 'ready', type: document.type, draft })
    } catch (e) {
      setPhase({ kind: 'failed', message: errorMessage(e) })
    }
  }, [id])
  useEffect(() => void load(), [load])

  const issueOffer = async (version: number) => {
    setError(null)
    try {
      const result = await issue.mutateAsync({ id, version })
      getEditor(id)?.adopt({ document: result.document, checks: result.checks })
      await load()
    } catch (e) {
      // A failed issue may leave a newer version (see `IssueDialog`).
      await getEditor(id)?.refresh()
      setError(errorMessage(e))
    }
  }
  const submit = (version: number) => (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    send.mutate(
      { ...values, recipients: splitAddresses(values.recipients), version },
      { onSuccess: (mail) => setPhase({ kind: 'sent', mail }), onError: (e2) => setError(errorMessage(e2)) },
    )
  }

  const alert = error && (
    <div role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger">
      {error}
    </div>
  )
  const name = phase.kind === 'ready' && phase.type === 'OFFER' ? 'Angebot' : 'Rechnung'

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent className="sm:max-w-[620px]">
        {phase.kind === 'sent' ? (
          <>
            <DialogHeader>
              <DialogTitle className="h flex items-center gap-2 text-lg">
                <CheckCircle2 className="size-5 text-ok" aria-hidden="true" />
                Gesendet
              </DialogTitle>
              <DialogDescription>An {phase.mail.recipients.join(', ')}. Steht im Verlauf des Belegs.</DialogDescription>
            </DialogHeader>
            {phase.mail.note && <div className="rounded-md bg-warn-soft px-3 py-2 text-warn">{phase.mail.note}</div>}
            <DialogFooter>
              <Button variant="primary" onClick={close}>
                Schließen
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind !== 'ready' || !phase.draft.configured || phase.draft.state !== 'ready' ? (
          <>
            <DialogHeader>
              <DialogTitle className="h text-lg">Per E-Mail senden</DialogTitle>
              <DialogDescription asChild>
                <div className="text-ink-2">
                  {phase.kind === 'loading' && 'Speichert und lädt …'}
                  {phase.kind === 'failed' && <span className="text-danger">{phase.message}</span>}
                  {phase.kind === 'ready' &&
                    (!phase.draft.configured
                      ? `Es ist noch kein E-Mail-Konto eingerichtet.${me.data?.role === 'admin' ? '' : ' Das macht ein Administrator unter Einstellungen → E-Mail.'}`
                      : phase.draft.state === 'outdated'
                        ? `${phase.type === 'OFFER' ? 'Das Angebot' : 'Die Rechnung'} wurde nach dem Ausstellen geändert. Gesendet wird immer das fixierte PDF – bitte zuerst erneut ausstellen.`
                        : phase.type === 'OFFER'
                          ? 'Vor dem Senden wird das Angebot ausgestellt: Das PDF wird fixiert und der Status auf „Beim Kunden“ gesetzt.'
                          : 'Die Rechnung ist noch nicht ausgestellt. Gesendet wird nur das endgültige PDF mit Rechnungsnummer.')}
                </div>
              </DialogDescription>
            </DialogHeader>
            {alert}
            <DialogFooter>
              {phase.kind === 'ready' && phase.draft.configured && (
                <Button asChild className="mr-auto">
                  <a href={previewUrl(id)} target="_blank" rel="noopener">
                    <Eye aria-hidden="true" />
                    Vorschau
                  </a>
                </Button>
              )}
              <Button onClick={close} disabled={busy}>
                Abbrechen
              </Button>
              {phase.kind === 'ready' && !phase.draft.configured && me.data?.role === 'admin' && (
                <Button
                  variant="primary"
                  onClick={() => {
                    close()
                    workspaceStore.getState().navigate({ page: 'settings', section: 'mail' })
                  }}
                >
                  E-Mail einrichten
                </Button>
              )}
              {phase.kind === 'ready' && phase.draft.configured && (
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    if (phase.type === 'OFFER') return void issueOffer(phase.draft.version)
                    close()
                    openIssueDialog(id)
                  }}
                >
                  {issue.isPending ? 'Stellt aus …' : phase.type === 'OFFER' ? 'Ausstellen und weiter' : 'Rechnung ausstellen'}
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <form className="flex flex-col gap-3" onSubmit={submit(phase.draft.version)} noValidate>
            <DialogHeader>
              <DialogTitle className="h text-lg">{name} per E-Mail senden</DialogTitle>
              <DialogDescription className="flex items-center gap-1.5">
                <Paperclip className="size-3.5" aria-hidden="true" />
                <a href={`/api/documents/${encodeURIComponent(id)}/pdf`} target="_blank" rel="noopener">
                  {phase.draft.filename}
                </a>
              </DialogDescription>
            </DialogHeader>
            <div className="fld">
              <label className="lbl" htmlFor="mail-to">
                An
              </label>
              <Input
                id="mail-to"
                value={values.recipients}
                placeholder="kunde@example.at"
                autoFocus={!values.recipients}
                onChange={(e) => setValues({ ...values, recipients: e.target.value })}
              />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor="mail-subject">
                Betreff
              </label>
              <Input id="mail-subject" value={values.subject} onChange={(e) => setValues({ ...values, subject: e.target.value })} />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor="mail-text">
                Text
              </label>
              <Textarea id="mail-text" rows={11} value={values.text} onChange={(e) => setValues({ ...values, text: e.target.value })} />
            </div>
            <label className="flex items-center gap-2">
              <Checkbox checked={values.copyToOffice} onCheckedChange={(v) => setValues({ ...values, copyToOffice: v === true })} />
              Kopie an {phase.draft.office}
            </label>
            {alert}
            <DialogFooter>
              <Button type="button" onClick={close} disabled={busy}>
                Abbrechen
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !splitAddresses(values.recipients).length || !values.subject.trim() || !values.text.trim()}
              >
                <Mail aria-hidden="true" />
                {send.isPending ? 'Sendet …' : 'Senden'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
