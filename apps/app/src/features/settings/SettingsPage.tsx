// U-Einstellungen: company data, number ranges, import (old documents, Datanorm catalogs). Changes only for administrators.
import { formatDocumentNumber, validateNumberPattern } from '@hte/shared'
import type { Company, NumberRanges } from '@hte/shared'
import { Building2, Hash, Mail, Search, Truck, Upload } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { toast } from 'sonner'
import { useCompanySettings, useMe, useNumberRanges, useSettingsMutations } from '@/api/queries'
import { LoadError } from '@/components/LoadError'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { COMPANY_FORM_KEY, NUMBERS_FORM_KEY, useFormDraft } from '@/workspace/formDrafts'
import { useTab } from '@/workspace/TabContext'
import { workspaceStore } from '@/workspace/store'
import type { SettingsSection } from '@/workspace/targets'
import { Choice } from '@/components/ui/choice'
import { ImportSection } from './ImportSection'
import { MailSection } from './MailSection'
import { SuppliersSection } from './SuppliersSection'

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode; keywords: string }[] = [
  { id: 'company', label: 'Firma & Bank', icon: <Building2 className="size-4" />, keywords: 'firma bank iban bic uid adresse telefon' },
  { id: 'numbers', label: 'Nummernkreise', icon: <Hash className="size-4" />, keywords: 'nummer angebot rechnung kunde muster' },
  {
    id: 'mail',
    label: 'E-Mail',
    icon: <Mail className="size-4" />,
    keywords: 'e-mail email postfach smtp imap senden empfangen versand konto absender anmeldecode',
  },
  {
    id: 'import',
    label: 'Import',
    icon: <Upload className="size-4" />,
    keywords: 'import altdaten alte app export datanorm katalog lieferant rabatt',
  },
  {
    id: 'suppliers',
    label: 'Lieferanten',
    icon: <Truck className="size-4" />,
    keywords: 'lieferant großhandel datanorm stand zugang login portal passwort rabatt nettopreis',
  },
]

export function SettingsPage({ section }: { section: SettingsSection }) {
  const { tabId } = useTab()
  const me = useMe()
  const [filter, setFilter] = useState('')
  const isAdmin = me.data?.role === 'admin'
  const visible = SECTIONS.filter((s) => !filter || `${s.label} ${s.keywords}`.toLowerCase().includes(filter.toLowerCase()))

  return (
    // Narrow windows: the sections are a row above the content instead of a column next to it.
    <div className="flex min-h-0 flex-1 max-[1100px]:flex-col">
      <nav
        className="sn flex w-[230px] flex-none flex-col gap-0.5 border-r border-line px-2.5 py-4 max-[1100px]:w-full max-[1100px]:flex-row max-[1100px]:items-center max-[1100px]:overflow-x-auto max-[1100px]:border-r-0 max-[1100px]:border-b max-[1100px]:px-5 max-[1100px]:py-2.5"
        aria-label="Einstellungsbereiche"
      >
        <div className="h px-2.5 pb-2.5 text-[19px] max-[1100px]:hidden">Einstellungen</div>
        <label className="srch mb-2.5 h-8 flex-none max-[1100px]:order-last max-[1100px]:mb-0 max-[1100px]:ml-auto max-[1100px]:w-[190px]">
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
            className="max-[1100px]:w-auto! max-[1100px]:flex-none max-[1100px]:whitespace-nowrap"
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
            {section === 'mail' && <MailSection readOnly={!isAdmin} />}
            {section === 'import' && <ImportSection readOnly={!isAdmin} />}
            {section === 'suppliers' && <SuppliersSection readOnly={!isAdmin} />}
          </div>
        </div>
        <div className="say flex flex-none items-center gap-2.5 border-t border-line px-7 py-2.5">
          {section === 'import'
            ? 'Importierte Belege lassen sich nicht automatisch zurücknehmen – deshalb zuerst der Probelauf.'
            : section === 'suppliers' || section === 'mail'
              ? 'Zugangsdaten sehen und ändern nur Administratoren; Agents haben keinen Zugriff.'
              : 'Änderungen gelten für neue Belege und Ausstellungen; ausgestellte PDFs bleiben unverändert.'}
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
  const { values, dirty, setValues, discard, sending } = useFormDraft<Company>(
    COMPANY_FORM_KEY,
    company.data === undefined ? null : (company.data ?? emptyCompany),
  )
  const title = <h1 className="h m-0 text-[21px]">Firma &amp; Bank</h1>
  // Never an empty form before the data is there: saving it would overwrite the real company data with blanks.
  if (!values)
    return (
      <>
        {title}
        {company.isError ? (
          <LoadError title="Die Firmendaten konnten nicht geladen werden." query={company} />
        ) : (
          <div className="say">Lädt …</div>
        )}
      </>
    )

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const done = sending()
    // The promise also settles when the tab was switched meanwhile; errors: toast by the mutation cache.
    save.mutateAsync(values).then(
      () => {
        done()
        toast.success('Firmendaten gespeichert')
      },
      () => undefined,
    )
  }
  return (
    <>
      {title}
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
            <Button type="button" disabled={!dirty} onClick={discard}>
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
  const { values, dirty, setValues, discard, sending } = useFormDraft<RangeValues>(
    NUMBERS_FORM_KEY,
    ranges.data ? rangeValues(ranges.data) : null,
  )
  if (!values) {
    if (ranges.isError) return <LoadError title="Die Nummernkreise konnten nicht geladen werden." query={ranges} />
    return <div className="say">Lädt …</div>
  }
  const errors = {
    OFFER: validateNumberPattern(values.OFFER),
    INVOICE: validateNumberPattern(values.INVOICE),
    CUSTOMER: validateNumberPattern(values.CUSTOMER),
  }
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
          <Choice
            className="h-7 min-w-0 flex-1 rounded-md border border-line-2 bg-white px-1.5 text-[12.5px] text-ink"
            aria-label="Vergabe"
            value={values[assign]}
            disabled={readOnly}
            onChange={(v) => setValues({ ...values, [assign]: v as 'create' | 'issue' })}
            options={[
              { value: 'create', label: 'beim Anlegen' },
              { value: 'issue', label: 'beim Ausstellen' },
            ]}
          />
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
          const done = sending()
          const input = {
            OFFER: { pattern: values.OFFER, assignOn: values.offerAssign },
            INVOICE: { pattern: values.INVOICE, assignOn: values.invoiceAssign },
            CUSTOMER: { pattern: values.CUSTOMER },
          }
          save.mutateAsync(input).then(
            () => {
              done()
              toast.success('Nummernkreise gespeichert')
            },
            () => undefined,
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
            <Button type="button" disabled={!dirty} onClick={discard}>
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
