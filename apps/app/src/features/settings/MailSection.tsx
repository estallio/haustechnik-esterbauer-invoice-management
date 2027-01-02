// Settings → E-Mail: the app's one mail account. It sends sign-in codes, offers and invoices, and receives the
// suppliers' Datanorm mails (what happens with those: Settings → Lieferanten). Password only sent, never shown.
import { useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import { useMailAccount, useMailAccountMutations, useMe } from '@/api/queries'
import type { MailAccountInput, MailAccountTest } from '@/api/types'
import { LoadError, loadFailed } from '@/components/LoadError'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorMessage } from '@/lib/errors'

const empty = { fromAddress: '', username: '', password: '', smtpHost: '', smtpPort: '587', imapHost: '', imapPort: '993', replyTo: '' }
type Values = typeof empty

export function MailSection({ readOnly }: { readOnly: boolean }) {
  const account = useMailAccount(!readOnly)
  const me = useMe()
  const { save, remove, test, testMail } = useMailAccountMutations()
  const [values, setValues] = useState<Values | null>(null)
  const [tested, setTested] = useState<MailAccountTest | null>(null)
  const stored = account.data ?? null
  const onError = (error: unknown) => toast.error(errorMessage(error))

  const head = (
    <>
      <h1 className="h m-0 text-[21px]">E-Mail</h1>
      <div className="say">
        Ein eigenes Postfach für die App. Sie verschickt darüber Anmeldecodes, Angebote und Rechnungen und liest die Datanorm-Mails der
        Lieferanten (einzustellen unter Lieferanten). Das Postfach wird nur gelesen – nichts wird verschoben oder gelöscht.
      </div>
    </>
  )
  if (readOnly) return head
  if (loadFailed(account))
    return (
      <>
        {head}
        <LoadError title="Das E-Mail-Konto konnte nicht geladen werden." query={account} />
      </>
    )
  if (account.isLoading)
    return (
      <>
        {head}
        <div className="say">Lädt …</div>
      </>
    )

  const input = (v: Values): MailAccountInput => ({
    fromAddress: v.fromAddress.trim(),
    username: v.username.trim() || v.fromAddress.trim(),
    smtpHost: v.smtpHost.trim(),
    smtpPort: Number(v.smtpPort),
    imapHost: v.imapHost.trim() || v.smtpHost.trim(),
    imapPort: Number(v.imapPort),
    replyTo: v.replyTo.trim(),
    ...(v.password ? { password: v.password } : {}),
  })
  const open = () => {
    setTested(null)
    setValues(stored ? { ...stored, password: '', smtpPort: String(stored.smtpPort), imapPort: String(stored.imapPort) } : empty)
  }
  const close = () => {
    setTested(null)
    setValues(null)
  }
  const runTest = (data: MailAccountInput) => {
    setTested(null)
    test.mutate(data, { onSuccess: setTested, onError })
  }
  const result = tested && (
    <div className="flex flex-col gap-0.5" role="status">
      {(
        [
          ['Senden', tested.smtp],
          ['Empfangen', tested.imap],
        ] as const
      ).map(([label, r]) => (
        <div key={label} className={r.ok ? 'say text-ok' : 'say text-danger'}>
          {label}: {r.message}
        </div>
      ))}
    </div>
  )

  if (!values)
    return (
      <>
        {head}
        <section className="sx" aria-label="E-Mail-Konto">
          <h2>E-Mail-Konto</h2>
          {stored ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  {stored.fromAddress}
                  <span className="say">
                    {' '}
                    · Postausgang {stored.smtpHost}:{stored.smtpPort} · Posteingang {stored.imapHost}:{stored.imapPort}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="destructive-ghost"
                  disabled={remove.isPending}
                  onClick={() =>
                    window.confirm(
                      'E-Mail-Konto entfernen? Danach kann die App keine Anmeldecodes mehr verschicken – neue Anmeldungen gehen nur noch mit einem Code vom Server.',
                    ) && remove.mutate(undefined, { onError })
                  }
                >
                  Entfernen
                </Button>
                <Button size="sm" onClick={open}>
                  Ändern
                </Button>
              </div>
              <div className="say">
                Antworten der Kunden gehen an {stored.replyTo || stored.fromAddress}
                {stored.replyTo ? '' : ' (das Postfach der App – dort liest niemand mit; besser eine Büro-Adresse eintragen)'}.
              </div>
              {result}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={test.isPending}
                  onClick={() => {
                    const { updatedAt: _, ...same } = stored
                    runTest(same)
                  }}
                >
                  {test.isPending ? 'Teste …' : 'Verbindung testen'}
                </Button>
                <Button
                  size="sm"
                  disabled={testMail.isPending}
                  onClick={() => testMail.mutate(undefined, { onSuccess: (r) => toast.success(`Testmail an ${r.sentTo} gesendet`), onError })}
                >
                  {testMail.isPending ? 'Sendet …' : `Testmail an ${me.data?.email ?? 'mich'}`}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <span className="say flex-1">Noch kein E-Mail-Konto eingerichtet.</span>
              <Button size="sm" variant="primary" onClick={open}>
                Einrichten
              </Button>
            </div>
          )}
        </section>
      </>
    )

  const data = input(values)
  // The stored password only goes to the servers and user it was entered for.
  const loginChanged =
    stored !== null && (['username', 'smtpHost', 'smtpPort', 'imapHost', 'imapPort'] as const).some((key) => data[key] !== stored[key])
  const incomplete =
    !data.fromAddress || !data.smtpHost || !data.smtpPort || !data.imapPort || ((!stored || loginChanged) && !values.password)
  const field = (key: keyof Values, label: string, extra: { placeholder?: string; help?: string; type?: string } = {}) => (
    <div className="fld">
      <label className="lbl" htmlFor={`mail-${key}`}>
        {label}
      </label>
      <Input
        id={`mail-${key}`}
        type={extra.type}
        value={values[key]}
        placeholder={extra.placeholder}
        autoComplete={key === 'password' ? 'new-password' : 'off'}
        aria-describedby={extra.help ? `mail-${key}-help` : undefined}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
      />
      {extra.help && (
        <div id={`mail-${key}-help`} className="say">
          {extra.help}
        </div>
      )}
    </div>
  )
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate(data, {
      onSuccess: () => {
        close()
        toast.success('E-Mail-Konto gespeichert')
      },
      onError,
    })
  }
  return (
    <>
      {head}
      <form className="sx" aria-label="E-Mail-Konto" onSubmit={submit} autoComplete="off">
        <h2>E-Mail-Konto</h2>
        <div className="grid grid-cols-2 gap-3 max-[700px]:grid-cols-1">
          {field('fromAddress', 'E-Mail-Adresse der App', { placeholder: 'app@example.at', type: 'email' })}
          {field('replyTo', 'Antworten an', {
            placeholder: 'office@example.at',
            type: 'email',
            help: 'Büro-Adresse: bekommt Antworten der Kunden und auf Wunsch eine Kopie jeder Mail.',
          })}
          {field('username', 'Benutzername', { placeholder: 'wie die Adresse' })}
          {field('password', 'Passwort', {
            type: 'password',
            placeholder: loginChanged ? 'neu eingeben (Zugang geändert)' : stored ? 'leer lassen = unverändert' : '',
          })}
          {field('smtpHost', 'Postausgangsserver (SMTP)', { placeholder: 'mail.example.at' })}
          {field('smtpPort', 'Port (SMTP)', { help: '587 (empfohlen) oder 465. Immer verschlüsselt.' })}
          {field('imapHost', 'Posteingangsserver (IMAP)', { placeholder: values.smtpHost || 'wie Postausgang' })}
          {field('imapPort', 'Port (IMAP)', { help: '993 oder 143. Immer verschlüsselt.' })}
        </div>
        {result}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" className="mr-auto" disabled={test.isPending || incomplete} onClick={() => runTest(data)}>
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
    </>
  )
}
