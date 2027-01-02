// Settings → Lieferanten → Datanorm-Mails: what the app does with the suppliers' mails in its mail account (the account
// itself: `MailSection.tsx`). The server reads it (read-only), imports attachments and starts fetches on notices.
import { useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import { isApiError } from '@/api/client'
import { useMailbox, useMailboxMessages, useMailboxMutations } from '@/api/queries'
import type { MailboxMessage } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { formatDateTime } from '@/lib/format'
import { workspaceStore } from '@/workspace/store'

const errorText = (error: unknown) => (isApiError(error) || error instanceof Error ? error.message : 'Unbekannter Fehler.')

const ACTION_LABELS: Record<MailboxMessage['action'], string> = {
  imported: 'eingelesen',
  fetch: 'Abruf ausgelöst',
  ignored: 'übergangen',
  unrecognized: 'nicht erkannt',
  failed: 'fehlgeschlagen',
}

export function MailboxSection({ readOnly }: { readOnly: boolean }) {
  const mailbox = useMailbox(!readOnly)
  const messages = useMailboxMessages(!readOnly)
  const { save, check } = useMailboxMutations()
  const [forwarders, setForwarders] = useState<string | null>(null)
  const stored = mailbox.data
  const unrecognized = messages.data?.items.filter((m) => m.action === 'unrecognized').length ?? 0
  const onError = (error: unknown) => toast.error(errorText(error))

  if (readOnly) {
    return (
      <section className="sx" aria-label="Datanorm-Mails">
        <h2>Datanorm-Mails</h2>
        <div className="say">Das Lesen der Mails stellen Administratoren ein.</div>
      </section>
    )
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate({ forwarders: forwarders?.trim() ?? '' }, { onSuccess: () => setForwarders(null), onError })
  }

  return (
    <section className="sx" aria-label="Datanorm-Mails">
      <h2>Datanorm-Mails</h2>
      <div className="say">
        Lieferanten-Mails mit Datanorm an das Postfach der App schicken oder weiterleiten lassen. Die App liest Anhänge wie Rabatt- und
        Preisdateien ein und startet bei Hinweis-Mails den Abruf des Lieferanten. Welcher Lieferant, erkennt sie an den Absendern unten
        bei jedem Lieferanten.
      </div>
      {stored && stored.account === null && (
        <div className="flex items-center gap-2">
          <span className="say flex-1">Dafür braucht die App ein E-Mail-Konto.</span>
          <Button size="sm" onClick={() => workspaceStore.getState().navigate({ page: 'settings', section: 'mail' })}>
            E-Mail einrichten
          </Button>
        </div>
      )}
      {stored && stored.account !== null && (
        <div className="flex flex-col gap-2">
          <form className="fld" aria-label="Weiterleiter" onSubmit={submit}>
            <label className="lbl" htmlFor="mailbox-forwarders">
              Weitergeleitet von
            </label>
            <div className="flex gap-2">
              <Input
                id="mailbox-forwarders"
                value={forwarders ?? stored.forwarders}
                placeholder="chef@firma.at, firma.at"
                autoComplete="off"
                aria-describedby="mailbox-forwarders-help"
                onChange={(e) => setForwarders(e.target.value)}
              />
              <Button type="submit" disabled={save.isPending || forwarders === null || forwarders.trim() === stored.forwarders}>
                Speichern
              </Button>
            </div>
            <div id="mailbox-forwarders-help" className="say">
              Adressen oder Domains, die Lieferanten-Mails hierher weiterleiten – nur bei ihnen zählt der ursprüngliche Absender.
            </div>
          </form>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              <Checkbox
                checked={stored.enabled}
                disabled={save.isPending}
                onCheckedChange={(v) => save.mutate({ enabled: v === true }, { onError })}
              />
              stündlich prüfen
            </label>
            <span className="say">{stored.account}</span>
            <Button size="sm" className="ml-auto" disabled={check.isPending} onClick={() => check.mutate(undefined, { onError })}>
              {check.isPending ? 'Prüfe …' : 'Jetzt prüfen'}
            </Button>
          </div>
          {stored.lastCheckAt && (
            <div className="say">
              Zuletzt geprüft {formatDateTime(stored.lastCheckAt)}:{' '}
              <span className={stored.lastCheckStatus === 'failed' ? 'text-danger' : undefined}>{stored.lastCheckMessage}</span>
            </div>
          )}
          {unrecognized > 0 && (
            <div className="say text-danger" role="status">
              {unrecognized === 1 ? '1 Mail' : `${unrecognized} Mails`} von Lieferanten nicht erkannt – vielleicht hat ein Lieferant den Weg
              geändert. Details in der Liste.
            </div>
          )}
          {(messages.data?.items.length ?? 0) > 0 && (
            <details open={unrecognized > 0}>
              <summary className="say">Zuletzt bearbeitete Mails</summary>
              <div className="mt-1">
                {messages.data!.items.map((m) => (
                  <div key={m.id} className="dr">
                    <span className="min-w-0 truncate" title={m.subject}>
                      {m.receivedAt ? formatDateTime(m.receivedAt) : '—'} · {m.supplierName ?? m.sender} · {m.subject}
                    </span>
                    <span
                      className={m.action === 'failed' || m.action === 'unrecognized' ? 'text-danger text-right' : 'text-right'}
                      title={[m.note, ...m.files.map((f) => `${f.name}: ${f.status}`)].filter(Boolean).join('\n')}
                    >
                      {ACTION_LABELS[m.action]}
                      {m.files.length > 0 && <span className="say"> ({m.files.map((f) => f.name).join(', ')})</span>}
                    </span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
