// U-Einstellungen: company data, number ranges, app settings. Changes only for administrators.
import { formatDocumentNumber, validateNumberPattern } from '@hte/shared'
import type { Company, NumberRanges } from '@hte/shared'
import { Building2, Hash, Search, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { toast } from 'sonner'
import { useAppSettings, useCompanySettings, useMe, useNumberRanges, useSettingsMutations } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useTab } from '@/workspace/TabContext'
import { workspaceStore } from '@/workspace/store'
import type { SettingsSection } from '@/workspace/targets'

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode; keywords: string }[] = [
  { id: 'company', label: 'Firma & Bank', icon: <Building2 className="size-4" />, keywords: 'firma bank iban bic uid adresse telefon' },
  { id: 'numbers', label: 'Nummernkreise', icon: <Hash className="size-4" />, keywords: 'nummer angebot rechnung kunde muster' },
  { id: 'app', label: 'API & KI-Agenten', icon: <Sparkles className="size-4" />, keywords: 'agent ki api ausstellen assistent' },
]

export function SettingsPage({ section }: { section: SettingsSection }) {
  const { tabId } = useTab()
  const me = useMe()
  const [filter, setFilter] = useState('')
  const isAdmin = me.data?.role === 'admin'
  const visible = SECTIONS.filter((s) => !filter || `${s.label} ${s.keywords}`.toLowerCase().includes(filter.toLowerCase()))

  return (
    <div className="flex min-h-0 flex-1">
      <nav
        className="sn flex w-[230px] flex-none flex-col gap-0.5 border-r border-line px-2.5 py-4 max-[1100px]:hidden"
        aria-label="Einstellungsbereiche"
      >
        <div className="h px-2.5 pb-2.5 text-[19px]">Einstellungen</div>
        <label className="srch mb-2.5 h-8">
          <Search className="size-4 flex-none" aria-hidden="true" />
          <input
            type="search"
            placeholder="Einstellung suchen"
            aria-label="Einstellung suchen"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        {visible.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-current={section === s.id ? 'true' : undefined}
            onClick={() => workspaceStore.getState().updateTarget(tabId, { page: 'settings', section: s.id })}
          >
            {s.icon}
            {s.label}
          </button>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="flex max-w-[860px] flex-col gap-3.5 px-7 pt-5 pb-7">
            {!isAdmin && (
              <div className="rounded-lg bg-warn-soft px-3 py-2 text-warn">Nur Administratoren können Einstellungen ändern.</div>
            )}
            {section === 'company' && <CompanySection readOnly={!isAdmin} />}
            {section === 'numbers' && <NumberRangesSection readOnly={!isAdmin} />}
            {section === 'app' && <AppSection readOnly={!isAdmin} />}
          </div>
        </div>
        <div className="say flex flex-none items-center gap-2.5 border-t border-line px-7 py-2.5">
          Änderungen gelten für neue Belege und Ausstellungen; ausgestellte PDFs bleiben unverändert.
        </div>
      </div>
    </div>
  )
}

const COMPANY_FIELDS: { key: keyof Company; label: string; wide?: boolean; placeholder?: string }[] = [
  { key: 'name', label: 'Firmenname', wide: true },
  { key: 'address', label: 'Straße', placeholder: 'Straße 1' },
  { key: 'place', label: 'PLZ und Ort', placeholder: '1234 Ort' },
  { key: 'tel', label: 'Telefon' },
  { key: 'email', label: 'E-Mail' },
  { key: 'website', label: 'Website' },
  { key: 'uid', label: 'UID (Absender)', placeholder: 'ATU00000000' },
  { key: 'iban', label: 'IBAN' },
  { key: 'bic', label: 'BIC' },
]

const emptyCompany: Company = { name: '', address: '', place: '', tel: '', email: '', website: '', iban: '', bic: '', uid: '' }

function CompanySection({ readOnly }: { readOnly: boolean }) {
  const company = useCompanySettings()
  const { company: save } = useSettingsMutations()
  const [values, setValues] = useState<Company>(emptyCompany)
  useEffect(() => {
    if (company.data !== undefined) setValues(company.data ?? emptyCompany)
  }, [company.data])
  const dirty = JSON.stringify(values) !== JSON.stringify(company.data ?? emptyCompany)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate(values, { onSuccess: () => toast.success('Firmendaten gespeichert') })
  }
  return (
    <>
      <h1 className="h m-0 text-[21px]">Firma &amp; Bank</h1>
      <form className="sx" aria-label="Firmendaten" onSubmit={submit}>
        <h2>Firmendaten</h2>
        {company.data === null && <div className="say text-warn">Noch keine Firmendaten – ohne sie kann kein PDF erstellt werden.</div>}
        <div className="grid grid-cols-2 gap-3 max-[700px]:grid-cols-1">
          {COMPANY_FIELDS.map((f) => (
            <div key={f.key} className={f.wide ? 'fld col-span-2 max-[700px]:col-span-1' : 'fld'}>
              <label className="lbl" htmlFor={`company-${f.key}`}>
                {f.label}
              </label>
              <Input
                id={`company-${f.key}`}
                value={values[f.key]}
                placeholder={f.placeholder}
                disabled={readOnly}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            </div>
          ))}
        </div>
        <div className="say">Erscheinen im Kopf und in der Fußzeile jedes PDFs. Die UID des Absenders ist auf Rechnungen Pflicht.</div>
        {!readOnly && (
          <div className="flex justify-end gap-2">
            <Button type="button" disabled={!dirty} onClick={() => setValues(company.data ?? emptyCompany)}>
              Verwerfen
            </Button>
            <Button type="submit" variant="primary" disabled={!dirty || save.isPending}>
              Speichern
            </Button>
          </div>
        )}
      </form>
    </>
  )
}

type RangeValues = { OFFER: string; INVOICE: string; CUSTOMER: string; offerAssign: 'create' | 'issue'; invoiceAssign: 'create' | 'issue' }

function rangeValues(r: NumberRanges): RangeValues {
  return {
    OFFER: r.OFFER.pattern,
    INVOICE: r.INVOICE.pattern,
    CUSTOMER: r.CUSTOMER.pattern,
    offerAssign: r.OFFER.assignOn,
    invoiceAssign: r.INVOICE.assignOn,
  }
}

function example(pattern: string): string {
  if (validateNumberPattern(pattern)) return ''
  try {
    return `z. B. ${formatDocumentNumber(pattern, { year: new Date().getFullYear(), seq: 18 })}`
  } catch {
    return ''
  }
}

function NumberRangesSection({ readOnly }: { readOnly: boolean }) {
  const ranges = useNumberRanges()
  const { numberRanges: save } = useSettingsMutations()
  const [values, setValues] = useState<RangeValues | null>(null)
  useEffect(() => {
    if (ranges.data) setValues(rangeValues(ranges.data))
  }, [ranges.data])
  if (!values || !ranges.data) return <div className="say">Lädt …</div>
  const errors = {
    OFFER: validateNumberPattern(values.OFFER),
    INVOICE: validateNumberPattern(values.INVOICE),
    CUSTOMER: validateNumberPattern(values.CUSTOMER),
  }
  const dirty = JSON.stringify(values) !== JSON.stringify(rangeValues(ranges.data))
  const valid = !errors.OFFER && !errors.INVOICE && !errors.CUSTOMER

  const field = (key: 'OFFER' | 'INVOICE' | 'CUSTOMER', label: string, assign?: 'offerAssign' | 'invoiceAssign') => (
    <div className="fld">
      <label className="lbl" htmlFor={`range-${key}`}>
        {label}
      </label>
      <Input
        id={`range-${key}`}
        value={values[key]}
        disabled={readOnly}
        aria-invalid={Boolean(errors[key])}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
      />
      <span className={errors[key] ? 'say text-danger' : 'say'}>{errors[key] ?? example(values[key])}</span>
      {assign && (
        <label className="say flex min-w-0 items-center gap-2">
          <span className="shrink-0">Vergabe</span>
          <select
            className="h-7 min-w-0 flex-1 rounded-md border border-line-2 bg-white px-1.5 text-[12.5px] text-ink"
            value={values[assign]}
            disabled={readOnly}
            onChange={(e) => setValues({ ...values, [assign]: e.target.value as 'create' | 'issue' })}
          >
            <option value="create">beim Anlegen</option>
            <option value="issue">beim Ausstellen</option>
          </select>
        </label>
      )}
    </div>
  )

  return (
    <>
      <h1 className="h m-0 text-[21px]">Nummernkreise</h1>
      <form
        className="sx"
        aria-label="Nummernkreise"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate(
            {
              OFFER: { pattern: values.OFFER, assignOn: values.offerAssign },
              INVOICE: { pattern: values.INVOICE, assignOn: values.invoiceAssign },
              CUSTOMER: { pattern: values.CUSTOMER },
            },
            { onSuccess: () => toast.success('Nummernkreise gespeichert') },
          )
        }}
      >
        <h2>Nummernkreise</h2>
        <div className="grid grid-cols-3 gap-3 max-[800px]:grid-cols-1">
          {field('OFFER', 'Angebote', 'offerAssign')}
          {field('INVOICE', 'Rechnungen', 'invoiceAssign')}
          {field('CUSTOMER', 'Kunden')}
        </div>
        <div className="say">
          Platzhalter: {'{YYYY}'} Jahr, {'{YY}'} kurzes Jahr, {'{SEQ}'} bzw. {'{SEQ:3}'} laufende Nummer (mind. 3 Stellen). Mit Jahr im
          Muster beginnt die Zählung jährlich bei 1. Rechnungsnummern werden beim Ausstellen vergeben; ausgestellte Nummern werden nie
          wieder vergeben.
        </div>
        {!readOnly && (
          <div className="flex justify-end gap-2">
            <Button type="button" disabled={!dirty} onClick={() => setValues(rangeValues(ranges.data))}>
              Verwerfen
            </Button>
            <Button type="submit" variant="primary" disabled={!dirty || !valid || save.isPending}>
              Speichern
            </Button>
          </div>
        )}
      </form>
    </>
  )
}

function AppSection({ readOnly }: { readOnly: boolean }) {
  const settings = useAppSettings()
  const { app: save } = useSettingsMutations()
  return (
    <>
      <h1 className="h m-0 text-[21px]">API &amp; KI-Agenten</h1>
      <section className="sx" aria-label="App-Einstellungen">
        <h2>KI-Agenten</h2>
        <div className="flex items-center gap-3">
          <label className="min-w-0 flex-1" htmlFor="agents-may-issue">
            Agents dürfen Rechnungen ausstellen
            <div className="say">
              Ausstellen vergibt die Rechnungsnummer und fixiert das PDF. Standard: aus – Agents legen nur Entwürfe an.
            </div>
          </label>
          <Switch
            id="agents-may-issue"
            checked={settings.data?.agentsMayIssue ?? false}
            disabled={readOnly || !settings.data || save.isPending}
            onCheckedChange={(checked) =>
              save.mutate(
                { agentsMayIssue: checked },
                {
                  onSuccess: (s) =>
                    toast.success(s.agentsMayIssue ? 'Agents dürfen jetzt ausstellen' : 'Agents dürfen nicht mehr ausstellen'),
                },
              )
            }
          />
        </div>
        <div className="say">API-Schlüssel für Agents (MCP) werden derzeit über die API angelegt (siehe apps/api/README.md).</div>
      </section>
    </>
  )
}
