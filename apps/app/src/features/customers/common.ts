import type { Customer } from '@/api/types'

export function customerKind(c: Pick<Customer, 'isBusiness'>) {
  return c.isBusiness ? 'Firma' : 'Privatkunde'
}
