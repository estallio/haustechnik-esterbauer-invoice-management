// Status shown in lists: the stored status plus due dates (overdue invoices, offers waiting at the customer).
import { isoDateInTimeZone } from '@hte/shared'
import type { DocumentSummary } from '@/api/types'
import { addDays, daysBetween, today } from './format'

/** Payment term assumed for „überfällig“ (the default invoice footer says „innerhalb von 14 Tagen“). */
export const PAYMENT_TERM_DAYS = 14
/** Offers at the customer for longer than this need a follow-up („Zu erledigen“). */
export const OFFER_FOLLOW_UP_DAYS = 21

export type StateTone = 'draft' | 'sent' | 'ok' | 'open' | 'late' | 'off'

export interface DocumentState {
  label: string
  tone: StateTone
  /** Belongs to „Zu erledigen“. */
  todo: boolean
}

type Summary = Pick<DocumentSummary, 'type' | 'status' | 'statusLabel' | 'date' | 'issuedAt'>

export function documentState(doc: Summary, now = today()): DocumentState {
  if (doc.type === 'INVOICE') {
    switch (doc.status) {
      case 'DRAFT':
        return { label: doc.statusLabel, tone: 'draft', todo: false }
      case 'SENT': {
        const from = doc.issuedAt ? isoDateInTimeZone(doc.issuedAt) : doc.date
        const overdue = daysBetween(addDays(from, PAYMENT_TERM_DAYS), now)
        if (overdue > 0) return { label: `${overdue} ${overdue === 1 ? 'Tag' : 'Tage'} überfällig`, tone: 'late', todo: true }
        return { label: 'Offen', tone: 'open', todo: false }
      }
      case 'PAID':
        return { label: doc.statusLabel, tone: 'ok', todo: false }
      default:
        return { label: doc.statusLabel, tone: 'off', todo: false }
    }
  }
  switch (doc.status) {
    case 'DRAFT':
      return { label: doc.statusLabel, tone: 'draft', todo: false }
    case 'SENT': {
      const days = daysBetween(doc.date, now)
      const waiting = days >= OFFER_FOLLOW_UP_DAYS
      return { label: days >= 7 ? `${days} Tage beim Kunden` : doc.statusLabel, tone: 'sent', todo: waiting }
    }
    case 'ACCEPTED':
      // Accepted offers still need an invoice.
      return { label: doc.statusLabel, tone: 'ok', todo: true }
    default:
      return { label: doc.statusLabel, tone: 'off', todo: false }
  }
}
