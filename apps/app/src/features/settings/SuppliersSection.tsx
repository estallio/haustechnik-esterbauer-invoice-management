// Settings → Lieferanten: per supplier which data the app has and from when (Artikelstamm, Änderungen, Rabatte,
// Nettopreise), and the portal login for the automatic downloads. The password is only ever sent, never shown – the
// API does not return it.
import { useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import { isApiError } from '@/api/client'
import { useSupplierAccount, useSupplierAccountMutations, useSupplierFetchMutations, useSupplierSources, useSuppliers } from '@/api/queries'
import type { LoginTestResult, Supplier, SupplierDataStatus } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Choice } from '@/components/ui/choice'
import { Input } from '@/components/ui/input'
import { formatDate, formatDateTime } from '@/lib/format'
import { MailboxSection } from './MailboxSection'

type Mark = NonNullable<SupplierDataStatus['catalog']>

const errorText = (error: unknown) => (isApiError(error) || error instanceof Error ? error.message : 'Unbekannter Fehler.')
const n = (value: number) => value.toLocaleString('de-AT')

export function SuppliersSection({ readOnly }: { readOnly: boolean }) {
  const suppliers = useSuppliers()
  const items = suppliers.data?.items ?? []
  return (
    <>
      <h1 className="h m-0 text-[21px]">Lieferanten</h1>
      <div className="say">
        Welche Daten die App von jedem Lieferanten hat und von wann: „Stand“ ist das Datum der Datei, „eingelesen“ der Zeitpunkt des
        Imports. Mit einer Abruf-Quelle holt die App neue Dateien selbst (täglich ab 5 Uhr oder mit „Jetzt abrufen“); sonst liest du sie
        unter Einstellungen → Import ein.
      </div>
      <MailboxSection readOnly={readOnly} />
      {suppliers.isLoading && <div className="say">Lädt …</div>}
      {suppliers.data && items.length === 0 && <div className="say">Noch keine Lieferanten – lege sie beim Import an.</div>}
      {items.map((s) => (
        <SupplierCard key={s.id} supplier={s} readOnly={readOnly} />
      ))}
    </>
  )
}

function SupplierCard({ supplier, readOnly }: { supplier: Supplier; readOnly: boolean }) {
  const st = supplier.dataStatus
  const running = supplier.lastImport?.status === 'running'
  return (
    <section className="sx" aria-label={supplier.name}>
      <h2>{supplier.name}</h2>
      <div>
        <StatusRow label="Artikelstamm" mark={st.catalog} unit="Artikel" empty="noch nicht eingelesen" />
        {st.changes && <StatusRow label="Änderungen" mark={st.changes} unit="Artikel geändert" empty="" />}
        <StatusRow label="Rabattgruppen" mark={st.discounts} unit="Gruppen" empty="keine hinterlegt" />
        <StatusRow label="Nettopreise" mark={st.netPrices} unit="Preise" empty="keine" />
        {running && (
          <div className="dr">
            <span className="text-ink-3">Import</span>
            <span className="text-brand-strong">läuft gerade …</span>
          </div>
        )}
      </div>
      <AutoFetch supplier={supplier} readOnly={readOnly} />
      <PortalAccount supplier={supplier} readOnly={readOnly} />
    </section>
  )
}

function StatusRow({ label, mark, unit, empty }: { label: string; mark: Mark | null; unit: string; empty: string }) {
  return (
    <div className="dr">
      <span className="text-ink-3">{label}</span>
      <span className="text-right">
        {mark ? (
          <>
            {mark.catalogDate && <>Stand {formatDate(mark.catalogDate)} · </>}
            {mark.importId ? 'eingelesen' : 'von Hand geändert'} {formatDateTime(mark.importedAt)} · {n(mark.count)} {unit}
            {mark.fileName && <span className="say"> ({mark.fileName})</span>}
          </>
        ) : (
          <span className="say">{empty}</span>
        )}
      </span>
    </div>
  )
}

const NO_SOURCE = 'none'

function AutoFetch({ supplier, readOnly }: { supplier: Supplier; readOnly: boolean }) {
  const sources = useSupplierSources()
  const { configure, fetchNow } = useSupplierFetchMutations(supplier.id)
  const source = sources.data?.items.find((s) => s.id === supplier.source)
  const run = supplier.lastFetch
  const running = run?.status === 'running'
  const onError = (error: unknown) => toast.error(errorText(error))
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-ink-3">Abruf-Quelle:</span>
        {readOnly ? (
          <span>{source?.label ?? 'nur von Hand'}</span>
        ) : (
          <Choice
            className="inp w-[300px]"
            aria-label={`Abruf-Quelle ${supplier.name}`}
            value={supplier.source ?? NO_SOURCE}
            disabled={configure.isPending}
            onChange={(value: string) => configure.mutate({ source: value === NO_SOURCE ? null : value }, { onError })}
            options={[
              { value: NO_SOURCE, label: 'nur von Hand' },
              ...(sources.data?.items ?? []).map((s) => ({ value: s.id, label: s.label })),
            ]}
          />
        )}
        {supplier.source && (
          <label className="flex items-center gap-2">
            <Checkbox
              checked={supplier.autoFetch}
              disabled={readOnly || configure.isPending}
              onCheckedChange={(v) => configure.mutate({ autoFetch: v === true }, { onError })}
            />
            täglich abrufen
          </label>
        )}
        {supplier.source && !readOnly && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={running || fetchNow.isPending}
            onClick={() => fetchNow.mutate(undefined, { onError })}
          >
            {running ? 'Abruf läuft …' : 'Jetzt abrufen'}
          </Button>
        )}
      </div>
      {source && <div className="say">{source.description}</div>}
      <MailSenders supplier={supplier} readOnly={readOnly} />
      {run && (
        <div className="say">
          Letzter Abruf {formatDateTime(run.startedAt)} ({run.trigger === 'schedule' ? 'täglich' : 'von Hand'}):{' '}
          <span className={run.status === 'failed' ? 'text-danger' : run.status === 'running' ? 'text-brand-strong' : undefined}>
            {run.status === 'running' ? 'läuft …' : run.message}
          </span>
          {run.files.length > 0 && run.status !== 'running' && (
            <> – {run.files.map((f) => (f.note ? `${f.name} (${f.note})` : f.name)).join(', ')}</>
          )}
        </div>
      )}
    </div>
  )
}

/** Sender addresses/domains of the supplier's mails for the Datanorm mailbox; saved when leaving the field. */
function MailSenders({ supplier, readOnly }: { supplier: Supplier; readOnly: boolean }) {
  const { configure } = useSupplierFetchMutations(supplier.id)
  const [value, setValue] = useState(supplier.mailSenders)
  const save = () => {
    if (value.trim() === supplier.mailSenders) return
    configure.mutate(
      { mailSenders: value.trim() },
      { onSuccess: () => toast.success(`Absender für ${supplier.name} gespeichert`), onError: (error) => toast.error(errorText(error)) },
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="text-ink-3" htmlFor={`senders-${supplier.id}`}>
        Absender im Postfach:
      </label>
      {readOnly ? (
        <span>{supplier.mailSenders || '—'}</span>
      ) : (
        <Input
          id={`senders-${supplier.id}`}
          className="min-w-[220px] flex-1"
          value={value}
          placeholder="z. B. impex.at oder datanorm@lieferant.at"
          onChange={(e) => setValue(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        />
      )}
    </div>
  )
}

const TEST_LABEL: Record<LoginTestResult['result'], string> = {
  ok: 'Login erfolgreich',
  failed: 'Login fehlgeschlagen',
  unsupported: 'Kein Test möglich',
}

function PortalAccount({ supplier, readOnly }: { supplier: Supplier; readOnly: boolean }) {
  const account = useSupplierAccount(supplier.id, !readOnly && supplier.hasAccount)
  const { save, remove, test } = useSupplierAccountMutations(supplier.id)
  const [tested, setTested] = useState<LoginTestResult | null>(null)
  const runTest = (input: { loginUrl?: string; username?: string; password?: string }) => {
    setTested(null)
    test.mutate(input, { onSuccess: setTested, onError: (error) => toast.error(errorText(error)) })
  }
  const testResult = tested && (
    <div className={tested.result === 'ok' ? 'say text-ok' : tested.result === 'failed' ? 'say text-danger' : 'say'} role="status">
      {TEST_LABEL[tested.result]}: {tested.message}
    </div>
  )
  const [editing, setEditing] = useState(false)
  const [values, setValues] = useState({ loginUrl: '', username: '', password: '' })
  const stored = account.data ?? null

  const open = () => {
    setValues({ loginUrl: stored?.loginUrl ?? '', username: stored?.username ?? '', password: '' })
    setTested(null)
    setEditing(true)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate(
      { loginUrl: values.loginUrl.trim(), username: values.username.trim(), ...(values.password ? { password: values.password } : {}) },
      {
        onSuccess: () => {
          setEditing(false)
          setTested(null)
          setValues({ loginUrl: '', username: '', password: '' })
          toast.success(`Zugang für ${supplier.name} gespeichert`)
        },
        onError: (error) => toast.error(errorText(error)),
      },
    )
  }
  const drop = () => {
    if (!window.confirm(`Portal-Zugang für ${supplier.name} löschen?`)) return
    remove.mutate(undefined, { onSuccess: () => toast.success('Zugang gelöscht'), onError: (error) => toast.error(errorText(error)) })
  }

  if (editing) {
    return (
      <form className="flex flex-col gap-3" aria-label={`Portal-Zugang ${supplier.name}`} onSubmit={submit} autoComplete="off">
        <div className="grid grid-cols-2 gap-3 max-[700px]:grid-cols-1">
          <div className="fld col-span-2 max-[700px]:col-span-1">
            <label className="lbl" htmlFor={`acc-url-${supplier.id}`}>
              Login-Adresse des Portals
            </label>
            <Input
              id={`acc-url-${supplier.id}`}
              value={values.loginUrl}
              placeholder="https://…"
              onChange={(e) => setValues({ ...values, loginUrl: e.target.value })}
            />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor={`acc-user-${supplier.id}`}>
              Benutzername / Kundennummer
            </label>
            <Input
              id={`acc-user-${supplier.id}`}
              value={values.username}
              autoComplete="off"
              onChange={(e) => setValues({ ...values, username: e.target.value })}
            />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor={`acc-pw-${supplier.id}`}>
              Passwort
            </label>
            <Input
              id={`acc-pw-${supplier.id}`}
              type="password"
              autoComplete="new-password"
              value={values.password}
              placeholder={stored ? 'leer lassen = unverändert' : ''}
              onChange={(e) => setValues({ ...values, password: e.target.value })}
            />
          </div>
        </div>
        <div className="say">
          Das Passwort wird verschlüsselt gespeichert und nie wieder angezeigt. Die App nutzt den Zugang nur, um Datanorm- und Rabattdateien
          aus dem Portal zu holen.
        </div>
        {testResult}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            className="mr-auto"
            disabled={test.isPending || !values.username.trim() || (!stored && !values.password)}
            onClick={() =>
              runTest({
                loginUrl: values.loginUrl.trim(),
                username: values.username.trim(),
                ...(values.password ? { password: values.password } : {}),
              })
            }
          >
            {test.isPending ? 'Teste …' : 'Login testen'}
          </Button>
          <Button
            type="button"
            onClick={() => {
              setEditing(false)
              setTested(null)
            }}
          >
            Abbrechen
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending || !values.username.trim() || (!stored && !values.password)}>
            Speichern
          </Button>
        </div>
      </form>
    )
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ink-3">Portal-Zugang:</span>
        <span className="min-w-0 flex-1">
          {!supplier.hasAccount ? (
            <span className="say">keiner hinterlegt</span>
          ) : stored ? (
            <>
              {stored.username}
              {stored.loginUrl && <span className="say"> · {stored.loginUrl}</span>}
              <span className="say"> · geändert {formatDateTime(stored.updatedAt)}</span>
            </>
          ) : (
            'hinterlegt'
          )}
        </span>
        {!readOnly && (
          <>
            {supplier.hasAccount && (
              <Button size="sm" variant="destructive-ghost" disabled={remove.isPending} onClick={drop}>
                Löschen
              </Button>
            )}
            {supplier.hasAccount && (
              <Button size="sm" disabled={test.isPending} onClick={() => runTest({})}>
                {test.isPending ? 'Teste …' : 'Login testen'}
              </Button>
            )}
            <Button size="sm" onClick={open} disabled={supplier.hasAccount && account.isLoading}>
              {supplier.hasAccount ? 'Ändern' : 'Zugang hinterlegen'}
            </Button>
          </>
        )}
      </div>
      {testResult}
    </div>
  )
}
