// Master data form of a customer (create and edit). Customer number: automatic from the number range.
import { useState } from 'react'
import type { FormEvent } from 'react'
import { isApiError } from '@/api/client'
import type { Customer, CustomerInput } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

export interface CustomerFormValues {
  name: string
  address: string
  isBusiness: boolean
  uid: string
  email: string
  phone: string
  notes: string
}

export const customerFormValues = (customer?: Customer | null): CustomerFormValues => ({
  name: customer?.name ?? '',
  address: customer?.address ?? '',
  isBusiness: customer?.isBusiness ?? false,
  uid: customer?.uid ?? '',
  email: customer?.email ?? '',
  phone: customer?.phone ?? '',
  notes: customer?.notes ?? '',
})

export function toCustomerInput(values: CustomerFormValues): CustomerInput {
  return {
    name: values.name.trim(),
    address: values.address.trim(),
    isBusiness: values.isBusiness,
    uid: values.isBusiness ? values.uid.trim() || null : null,
    email: values.email.trim() || null,
    phone: values.phone.trim() || null,
    notes: values.notes,
  }
}

export function CustomerFields({
  values,
  onChange,
  errors = {},
  customerNumber,
  idPrefix,
}: {
  values: CustomerFormValues
  onChange: (values: CustomerFormValues) => void
  errors?: Partial<Record<keyof CustomerFormValues, string>>
  customerNumber?: string | null
  idPrefix: string
}) {
  const set = <K extends keyof CustomerFormValues>(key: K, value: CustomerFormValues[K]) => onChange({ ...values, [key]: value })
  const id = (name: string) => `${idPrefix}-${name}`
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="fld col-span-2">
        <label className="lbl" htmlFor={id('name')}>
          Name
        </label>
        <Input
          id={id('name')}
          value={values.name}
          onChange={(e) => set('name', e.target.value)}
          aria-invalid={Boolean(errors.name)}
          autoFocus
        />
        {errors.name && <span className="say text-danger">{errors.name}</span>}
      </div>
      <div className="fld col-span-2">
        <label className="lbl" htmlFor={id('address')}>
          Rechnungsadresse
        </label>
        <Textarea
          id={id('address')}
          rows={3}
          value={values.address}
          onChange={(e) => set('address', e.target.value)}
          placeholder={'Straße Nr.\nPLZ Ort'}
        />
      </div>
      <label className="col-span-2 flex items-center gap-2">
        <Checkbox checked={values.isBusiness} onCheckedChange={(v) => set('isBusiness', v === true)} />
        Unternehmen (Firmenkunde, mit UID)
      </label>
      <div className="fld">
        <label className="lbl" htmlFor={id('uid')}>
          UID
        </label>
        <Input
          id={id('uid')}
          value={values.uid}
          disabled={!values.isBusiness}
          onChange={(e) => set('uid', e.target.value)}
          placeholder="ATU12345678"
        />
      </div>
      <div className="fld">
        <span className="lbl">Kundennummer</span>
        <div className="flex h-8 items-center text-ink-3">{customerNumber ?? 'wird automatisch vergeben'}</div>
      </div>
      <div className="fld">
        <label className="lbl" htmlFor={id('email')}>
          E-Mail
        </label>
        <Input id={id('email')} type="email" value={values.email} onChange={(e) => set('email', e.target.value)} />
      </div>
      <div className="fld">
        <label className="lbl" htmlFor={id('phone')}>
          Telefon
        </label>
        <Input id={id('phone')} type="tel" value={values.phone} onChange={(e) => set('phone', e.target.value)} />
      </div>
      <div className="fld col-span-2">
        <label className="lbl" htmlFor={id('notes')}>
          Notizen
        </label>
        <Textarea id={id('notes')} rows={3} value={values.notes} onChange={(e) => set('notes', e.target.value)} />
      </div>
    </div>
  )
}

/** Field errors from a 422 of the API. */
export function fieldErrors(error: unknown): Partial<Record<keyof CustomerFormValues, string>> {
  if (!isApiError(error) || !error.issues) return {}
  const out: Partial<Record<keyof CustomerFormValues, string>> = {}
  for (const issue of error.issues) {
    const key = issue.path[0]
    if (typeof key === 'string' && key in customerFormValues()) out[key as keyof CustomerFormValues] = issue.message
  }
  return out
}

export function CustomerDialog({
  open,
  title,
  initial,
  submitLabel,
  onSubmit,
  onClose,
  pending,
  error,
}: {
  open: boolean
  title: string
  initial: CustomerFormValues
  submitLabel: string
  onSubmit: (values: CustomerFormValues) => void
  onClose: () => void
  pending: boolean
  error: unknown
}) {
  const [values, setValues] = useState(initial)
  const [localError, setLocalError] = useState<string | null>(null)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!values.name.trim()) {
      setLocalError('Der Name fehlt.')
      return
    }
    setLocalError(null)
    onSubmit(values)
  }
  const errors = { ...fieldErrors(error), ...(localError ? { name: localError } : {}) }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[560px]">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle className="h text-lg">{title}</DialogTitle>
            <DialogDescription>Stammdaten des Kunden. Die Kundennummer wird automatisch vergeben.</DialogDescription>
          </DialogHeader>
          <CustomerFields values={values} onChange={setValues} errors={errors} idPrefix="new-customer" />
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
