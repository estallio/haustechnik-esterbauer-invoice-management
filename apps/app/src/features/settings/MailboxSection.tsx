// Settings → Lieferanten → Datanorm-Postfach: the IMAP mailbox the suppliers' Datanorm mails are forwarded to. The
// server reads it (read-only), imports attachments and starts fetches on notices. Password only sent, never shown.
import { useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import { isApiError } from '@/api/client'
import { useMailbox, useMailboxMessages, useMailboxMutations } from '@/api/queries'
import type { LoginTestResult, MailboxMessage } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { formatDateTime } from '@/lib/format'

const errorText = (error: unknown) => (isApiError(error) || error instanceof Error ? error.message : 'Unbekannter Fehler.')

const ACTION_LABELS: Record<MailboxMessage['action'], string> = {
  imported: 'eingelesen',
  fetch: 'Abruf ausgelöst',
  ignored: 'übergangen',
  unrecognized: 'nicht erkannt',
  failed: 'fehlgeschlagen',
}

const empty = { host: '', port: '', secure: true, username: '', password: '', folder: 'INBOX', forwarders: '' }

export function MailboxSection({ readOnly }: { readOnly: boolean }) {
  const mailbox = useMailbox(!readOnly)
  const messages = useMailboxMessages(!readOnly && Boolean(mailbox.data))
  const { save, remove, test, check } = useMailboxMutations()
  const [editing, setEditing] = useState(false)
  const [values, setValues] = useState(empty)
  const [tested, setTested] = useState<LoginTestResult | null>(null)
  const stored = mailbox.data ?? null
  const unrecognized = messages.data?.items.filter((m) => m.action === 'unrecognized').length ?? 0
  const onError = (error: unknown) => toast.error(errorText(error))

  if (readOnly) {
    return (
      <section className="sx" aria-label="Datanorm-Postfach">
        <h2>Datanorm-Postfach</h2>
        <div className="say">Das Postfach stellen Administratoren ein.</div>
      </section>
    )
  }

  const form = () => ({
    host: values.host.trim(),
    ...(values.port.trim() ? { port: Number(values.port) } : {}),
    secure: values.secure,
    username: values.username.trim(),
    folder: values.folder.trim() || 'INBOX',
    forwarders: values.forwarders.trim(),
    ...(values.password ? { password: values.password } : {}),
  })
  // The stored password only goes to the server and user it was entered for.
  const loginChanged =
    stored !== null &&
    (values.host.trim() !== stored.host ||
      Number(values.port.trim() || (values.secure ? 993 : 143)) !== stored.port ||
      values.username.trim() !== stored.username)
  const incomplete = !values.host.trim() || !values.username.trim() || ((!stored || loginChanged) && !values.password)
  const open = () => {
    setValues(
      stored
        ? {
            host: stored.host,
            port: String(stored.port),
            secure: stored.secure,
            username: stored.username,
            password: '',
            folder: stored.folder,
            forwarders: stored.forwarders,
          }
        : empty,
    )
    setTested(null)
    setEditing(true)
  }
  const close = () => {
    setEditing(false)
    setTested(null)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate(form(), {
      onSuccess: () => {
        close()
        toast.success('Postfach gespeichert')
      },
      onError,
    })
  }
  const runTest = (input: Parameters<typeof test.mutate>[0]) => {
    setTested(null)
    test.mutate(input, { onSuccess: setTested, onError })
  }
  const testResult = tested && (
    <div className={tested.result === 'ok' ? 'say text-ok' : 'say text-danger'} role="status">
      {tested.result === 'ok' ? 'Verbindung erfolgreich' : 'Verbindung fehlgeschlagen'}: {tested.message}
    </div>
  )
  const field = (
    key: 'host' | 'port' | 'username' | 'folder' | 'forwarders',
    label: string,
    extra: { placeholder?: string; wide?: boolean; help?: string } = {},
  ) => (
    <div className={extra.wide ? 'fld col-span-2 max-[700px]:col-span-1' : 'fld'}>
      <label className="lbl" htmlFor={`mailbox-${key}`}>
        {label}
      </label>
      <Input
        id={`mailbox-${key}`}
        value={values[key]}
        placeholder={extra.placeholder}
        autoComplete="off"
        aria-describedby={extra.help ? `mailbox-${key}-help` : undefined}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
      />
      {extra.help && (
        <div id={`mailbox-${key}-help`} className="say">
          {extra.help}
        </div>
      )}
    </div>
  )

  return (
    <section className="sx" aria-label="Datanorm-Postfach">
      <h2>Datanorm-Postfach</h2>
      <div className="say">
        Ein eigenes Postfach, an das alle Mails mit Datanorm weitergeleitet werden. Die App liest es (nur lesend – nichts wird verschoben
        oder gelöscht), liest Anhänge wie Rabatt- und Preisdateien ein und startet bei Hinweis-Mails den Abruf des Lieferanten. Welcher
        Lieferant, erkennt sie an den Absendern unten bei jedem Lieferanten.
      </div>

      {editing ? (
        <form className="flex flex-col gap-3" aria-label="Postfach einstellen" onSubmit={submit} autoComplete="off">
          <div className="grid grid-cols-2 gap-3 max-[700px]:grid-cols-1">
            {field('host', 'IMAP-Server', { placeholder: 'imap.example.at' })}
            {field('port', 'Port', { placeholder: values.secure ? '993' : '143' })}
            {field('username', 'Benutzer (meist die Adresse)')}
            <div className="fld">
              <label className="lbl" htmlFor="mailbox-password">
                Passwort
              </label>
              <Input
                id="mailbox-password"
                type="password"
                autoComplete="new-password"
                value={values.password}
                placeholder={loginChanged ? 'neu eingeben (Zugang geändert)' : stored ? 'leer lassen = unverändert' : ''}
                onChange={(e) => setValues({ ...values, password: e.target.value })}
              />
            </div>
            {field('folder', 'Ordner')}
            <label className="flex items-center gap-2 self-end pb-2">
              <Checkbox checked={values.secure} onCheckedChange={(v) => setValues({ ...values, secure: v === true })} />
              Verschlüsselt (SSL/TLS)
            </label>
            {field('forwarders', 'Weitergeleitet von', {
              placeholder: 'chef@firma.at, firma.at',
              wide: true,
              help: 'Adressen oder Domains, die Lieferanten-Mails hierher weiterleiten – nur bei ihnen zählt der ursprüngliche Absender.',
            })}
          </div>
          {testResult}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" className="mr-auto" disabled={test.isPending || incomplete} onClick={() => runTest(form())}>
              {test.isPending ? 'Teste …' : 'Verbindung testen'}
            </Button>
            <Button type="button" onClick={close}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={save.isPending || incomplete}>
              Speichern
            </Button>
          </div>
        </form>
      ) : stored ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">
              {stored.username}
              <span className="say">
                {' '}
                · {stored.host}:{stored.port} · Ordner {stored.folder}
              </span>
            </span>
            <Button
              size="sm"
              variant="destructive-ghost"
              disabled={remove.isPending}
              onClick={() => window.confirm('Datanorm-Postfach entfernen?') && remove.mutate(undefined, { onError })}
            >
              Entfernen
            </Button>
            <Button size="sm" disabled={test.isPending} onClick={() => runTest({})}>
              {test.isPending ? 'Teste …' : 'Verbindung testen'}
            </Button>
            <Button size="sm" onClick={open}>
              Ändern
            </Button>
          </div>
          {testResult}
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              <Checkbox
                checked={stored.enabled}
                disabled={save.isPending}
                onCheckedChange={(v) =>
                  save.mutate(
                    {
                      host: stored.host,
                      port: stored.port,
                      secure: stored.secure,
                      username: stored.username,
                      folder: stored.folder,
                      enabled: v === true,
                    },
                    { onError },
                  )
                }
              />
              stündlich prüfen
            </label>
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
      ) : (
        <div className="flex items-center gap-2">
          <span className="say flex-1">Noch kein Postfach eingestellt.</span>
          <Button size="sm" onClick={open}>
            Postfach einstellen
          </Button>
        </div>
      )}
    </section>
  )
}
