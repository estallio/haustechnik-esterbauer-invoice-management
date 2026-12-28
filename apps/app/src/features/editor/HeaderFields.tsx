// Header of the document: customer (search + quick create), site, subject, dates, service period; second row
// (Weitere Angaben): project (internal), headline, VAT, number.
import { formatPercent } from '@hte/shared'
import { ChevronDown, ChevronUp, Plus, User } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useCreateCustomer, useCustomers, useSites } from '@/api/queries'
import type { Customer } from '@/api/types'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CustomerDialog, customerFormValues, toCustomerInput } from '@/features/customers/CustomerForm'
import { cn } from '@/lib/utils'
import { useDebounced } from '@/lib/useDebounced'
import { worst } from './checks'
import { useEditorView } from './context'
import { useEditorState } from './editorStore'
import { CalendarField, dateCalendar, optionalDateCalendar, servicePeriodCalendar } from './CalendarField'
import { Field, dateField, optionalDateField, servicePeriodField } from './fields'
import { fieldId } from './live'
import type { Draft } from './model'
import { Choice } from '@/components/ui/choice'

export function HeaderFields({ readOnly }: { readOnly: boolean }) {
  const { editor, index } = useEditorView()
  const draft = useEditorState(editor, (s) => s.draft)
  const docId = editor.id
  const showMore = useEditorState(editor, (s) => s.showMore)
  const set = (patch: Partial<Draft>, key?: string) => editor.edit((d) => ({ ...d, ...patch }), key ? { key } : {})
  const state = (field: string) => {
    const level = worst(index.fields.get(field))
    return {
      'aria-invalid': level === 'error' || undefined,
      className: level === 'warning' ? 'warn' : undefined,
      title: index.fields
        .get(field)
        ?.map((c) => c.message)
        .join('\n'),
    }
  }
  const isOffer = draft.type === 'OFFER'

  return (
    <>
      <div className={cn('hf', !isOffer && 'inv')}>
        <Field label="Kunde" htmlFor={fieldId(docId, 'customer')} className="wide">
          <CustomerPicker draft={draft} readOnly={readOnly} invalid={state('customer')} />
        </Field>
        <Field label="Betreff" htmlFor={fieldId(docId, 'subject')} className="wide">
          <input
            id={fieldId(docId, 'subject')}
            className="inp"
            value={draft.subject}
            disabled={readOnly}
            placeholder="z. B. Heizungstausch – im PDF als „Betreff“"
            onChange={(e) => set({ subject: e.target.value }, 'subject')}
          />
        </Field>
        <Field label={isOffer ? 'Datum' : 'Rechnungsdatum'} htmlFor={fieldId(docId, 'date')}>
          <CalendarField
            calendar={dateCalendar}
            aria-label={isOffer ? 'Datum' : 'Rechnungsdatum'}
            id={fieldId(docId, 'date')}
            className={cn('inp', state('date').className)}
            disabled={readOnly}
            value={draft.date}
            {...dateField}
            onCommit={(date) => set({ date }, 'date')}
          />
        </Field>
        {isOffer && (
          <Field label="Gültig bis" htmlFor={fieldId(docId, 'validUntil')}>
            <CalendarField
              calendar={optionalDateCalendar}
              aria-label="Gültig bis"
              id={fieldId(docId, 'validUntil')}
              className="inp"
              placeholder="TT.MM.JJJJ"
              disabled={readOnly}
              value={draft.validUntil}
              {...optionalDateField}
              onCommit={(validUntil) => set({ validUntil }, 'validUntil')}
            />
          </Field>
        )}
        <Field label="Leistungszeitraum" htmlFor={fieldId(docId, 'servicePeriod')}>
          <CalendarField
            calendar={servicePeriodCalendar}
            aria-label="Leistungszeitraum"
            id={fieldId(docId, 'servicePeriod')}
            {...state('servicePeriod')}
            className={cn('inp', state('servicePeriod').className)}
            placeholder="Datum, von – bis oder Text"
            disabled={readOnly}
            value={draft.servicePeriod}
            {...servicePeriodField}
            onCommit={(servicePeriod) => set({ servicePeriod }, 'servicePeriod')}
          />
        </Field>
      </div>
      {showMore && (
        <div className="hf more">
          <Field label="Standort" htmlFor={fieldId(docId, 'site')}>
            <SitePicker draft={draft} readOnly={readOnly} />
          </Field>
          <Field label="Projekt (intern)" htmlFor={fieldId(docId, 'projectName')}>
            <input
              id={fieldId(docId, 'projectName')}
              className="inp"
              value={draft.projectName}
              disabled={readOnly}
              placeholder="nur für Suche und Listen"
              onChange={(e) => set({ projectName: e.target.value }, 'projectName')}
            />
          </Field>
          <Field label="Überschrift" htmlFor={fieldId(docId, 'headline')}>
            <input
              id={fieldId(docId, 'headline')}
              className="inp"
              value={draft.headline}
              disabled={readOnly}
              onChange={(e) => set({ headline: e.target.value }, 'headline')}
            />
          </Field>
          <Field label="USt. %" htmlFor={fieldId(docId, 'vatRate')}>
            <Choice
              id={fieldId(docId, 'vatRate')}
              aria-invalid={state('vatRate')['aria-invalid']}
              title={state('vatRate').title}
              className={cn('inp', state('vatRate').className)}
              disabled={readOnly}
              value={String(draft.vatRate)}
              onChange={(v) => set({ vatRate: Number(v) })}
              options={[...new Set([20, 13, 10, 0, draft.vatRate])].map((rate) => ({
                value: String(rate),
                label: `${formatPercent(rate)} %`,
              }))}
            />
          </Field>
          <Field label="Nummer" htmlFor={fieldId(docId, 'number')}>
            <input
              id={fieldId(docId, 'number')}
              {...state('number')}
              className={cn('inp', state('number').className)}
              value={draft.number ?? ''}
              placeholder={draft.type === 'INVOICE' ? 'beim Ausstellen' : 'automatisch'}
              disabled={readOnly}
              onChange={(e) => set({ number: e.target.value.trim() ? e.target.value : null }, 'number')}
            />
          </Field>
          <div className="flex items-end">
            <span className="say pb-2">Kundennr. {draft.customer.customerNumber ?? '—'}</span>
          </div>
        </div>
      )}
      <div className="-mt-1 flex px-5 pb-2">
        <button
          type="button"
          className="say inline-flex items-center gap-1 border-0 bg-transparent p-0 hover:text-ink"
          aria-expanded={showMore}
          onClick={() => editor.setView({ showMore: !showMore })}
        >
          {showMore ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          {showMore
            ? 'Weniger Angaben'
            : `Weitere Angaben: Standort${draft.site ? ` (${draft.site.name})` : ''}, Projekt, Überschrift, USt. ${formatPercent(draft.vatRate)} %, Nummer`}
        </button>
      </div>
    </>
  )
}

/** List entry „Neuen Kunden anlegen“ (the others have the customer's id). */
const NEW_CUSTOMER = '__new'

function CustomerPicker({
  draft,
  readOnly,
  invalid,
}: {
  draft: Draft
  readOnly: boolean
  invalid: { 'aria-invalid'?: boolean; className?: string; title?: string }
}) {
  const { editor } = useEditorView()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 200)
  const customers = useCustomers(q)
  const create = useCreateCustomer()
  const [creating, setCreating] = useState<string | null>(null)
  const [marked, setMarked] = useState('')
  // The list still shows the result of an earlier text.
  const stale = text.trim() !== q || customers.isPlaceholderData

  const choose = (customer: Customer) => {
    editor.edit((d) => ({
      ...d,
      customerId: customer.id,
      customer: {
        name: customer.name,
        address: customer.address,
        uid: customer.uid,
        customerNumber: customer.customerNumber,
        isBusiness: customer.isBusiness,
      },
      ...(d.customerId !== customer.id ? { siteId: null, site: null } : {}),
    }))
    setOpen(false)
    setText('')
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild disabled={readOnly}>
          <button
            type="button"
            id={fieldId(editor.id, 'customer')}
            className={cn('srch w-full text-left', invalid.className)}
            aria-invalid={invalid['aria-invalid']}
            title={invalid.title}
            aria-label={`Kunde: ${draft.customer.name || 'nicht gewählt'}`}
          >
            <User className="size-4 flex-none" aria-hidden="true" />
            <span className={cn('min-w-0 flex-1 truncate', draft.customer.name ? 'text-ink' : 'text-ink-3')}>
              {draft.customer.name.split('\n')[0] || 'Kunde wählen …'}
            </span>
            {draft.customer.customerNumber && <span className="say">{draft.customer.customerNumber}</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[380px] p-0">
          <Command
            shouldFilter={false}
            value={marked}
            onValueChange={setMarked}
            onKeyDown={(e) => {
              // Enter must not take a customer who doesn't match what was typed.
              if (e.key === 'Enter' && stale && marked !== NEW_CUSTOMER) e.preventDefault()
            }}
          >
            <CommandInput placeholder="Name, Ort oder Kundennummer" value={text} onValueChange={setText} aria-label="Kunden suchen" />
            <CommandList>
              <CommandEmpty>{customers.isFetching ? 'Sucht …' : 'Kein Kunde gefunden.'}</CommandEmpty>
              <CommandGroup heading="Kunden">
                {(customers.data?.items ?? []).slice(0, 30).map((c) => (
                  <CommandItem key={c.id} value={c.id} onSelect={() => choose(c)}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{c.name}</div>
                      <div className="say truncate">{c.address.replace(/\n/g, ', ')}</div>
                    </div>
                    <span className="say">{c.customerNumber}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandGroup>
                <CommandItem
                  value={NEW_CUSTOMER}
                  onSelect={() => {
                    setOpen(false)
                    setCreating(text.trim())
                  }}
                >
                  <Plus /> Neuen Kunden anlegen{text.trim() ? ` „${text.trim()}“` : ''} …
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {creating !== null && (
        <CustomerDialog
          open
          title="Neuer Kunde"
          initial={{ ...customerFormValues(), name: creating }}
          submitLabel="Anlegen und übernehmen"
          pending={create.isPending}
          error={create.error}
          onClose={() => setCreating(null)}
          onSubmit={(values) =>
            create.mutate(toCustomerInput(values), {
              onSuccess: (customer) => {
                choose(customer)
                setCreating(null)
                toast.success(`Kunde ${customer.customerNumber ?? ''} angelegt`)
              },
            })
          }
        />
      )}
    </>
  )
}

function SitePicker({ draft, readOnly }: { draft: Draft; readOnly: boolean }) {
  const { editor } = useEditorView()
  const sites = useSites(draft.customerId ?? '')
  const list = draft.customerId ? (sites.data?.items ?? []) : []
  return (
    <Choice
      id={fieldId(editor.id, 'site')}
      className="inp"
      disabled={readOnly || !draft.customerId}
      value={draft.siteId ?? ''}
      onChange={(v) => {
        const site = list.find((s) => s.id === v)
        editor.edit((d) => ({ ...d, siteId: site?.id ?? null, site: site ? { name: site.name, address: site.address } : null }))
      }}
      options={[
        {
          value: '',
          label:
            draft.site && !draft.siteId
              ? `${draft.site.name} (ohne Verknüpfung)`
              : draft.customerId
                ? list.length
                  ? 'Kein Standort'
                  : 'Kunde hat keine Standorte'
                : 'Zuerst Kunde wählen',
        },
        ...list.map((s) => ({ value: s.id, label: s.name })),
      ]}
    />
  )
}
