// Saved views of the document list (left navigation): Zu erledigen, Entwürfe, Offene Rechnungen, Angebote beim Kunden.
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { documentPageQuery } from '@/api/queries'
import type { DocumentListParams } from '@/api/queries'
import type { DocumentSummary } from '@/api/types'
import { documentState } from '@/lib/documentState'
import type { DocumentView } from '@/workspace/targets'

/** Server filter of a saved view (`todo` is computed from several lists). */
export const VIEW_FILTERS: Record<Exclude<DocumentView, 'todo'>, DocumentListParams> = {
  drafts: { status: 'DRAFT' },
  'open-invoices': { type: 'INVOICE', status: 'SENT' },
  'offers-sent': { type: 'OFFER', status: 'SENT' },
}

/** Lists the „Zu erledigen“ view is computed from (overdue invoices, offers waiting or accepted). */
export const TODO_SOURCES: DocumentListParams[] = [
  { type: 'INVOICE', status: 'SENT' },
  { type: 'OFFER', status: 'SENT' },
  { type: 'OFFER', status: 'ACCEPTED' },
]

export function useTodoDocuments(extra: Pick<DocumentListParams, 'q' | 'type'> = {}) {
  const withInvoices = !extra.type || extra.type === 'INVOICE'
  const withOffers = !extra.type || extra.type === 'OFFER'
  const invoices = useQuery({ ...documentPageQuery({ ...TODO_SOURCES[0]!, q: extra.q }), enabled: withInvoices })
  const offersSent = useQuery({ ...documentPageQuery({ ...TODO_SOURCES[1]!, q: extra.q }), enabled: withOffers })
  const accepted = useQuery({ ...documentPageQuery({ ...TODO_SOURCES[2]!, q: extra.q }), enabled: withOffers })
  const items = useMemo(() => {
    const all: DocumentSummary[] = [
      ...(withInvoices ? (invoices.data?.items ?? []) : []),
      ...(withOffers ? (offersSent.data?.items ?? []) : []),
      ...(withOffers ? (accepted.data?.items ?? []) : []),
    ]
    return all.filter((doc) => documentState(doc).todo).sort((a, b) => a.date.localeCompare(b.date))
  }, [withInvoices, withOffers, invoices.data, offersSent.data, accepted.data])
  const isLoading = (withInvoices && invoices.isLoading) || (withOffers && (offersSent.isLoading || accepted.isLoading))
  const sources = [...(withInvoices ? [invoices] : []), ...(withOffers ? [offersSent, accepted] : [])]
  const failed = sources.filter((q) => q.isError && !q.data)
  return {
    items,
    isLoading,
    isError: failed.length > 0,
    isFetching: failed.some((q) => q.isFetching),
    error: failed[0]?.error,
    refetch: () => Promise.all(failed.map((q) => q.refetch())),
  }
}

/** Counts for the left navigation. */
export function useViewCounts(): Partial<Record<DocumentView, number>> {
  const todo = useTodoDocuments()
  const drafts = useQuery(documentPageQuery({ ...VIEW_FILTERS.drafts, limit: 1 }))
  const openInvoices = useQuery(documentPageQuery({ ...VIEW_FILTERS['open-invoices'], limit: 1 }))
  const offersSent = useQuery(documentPageQuery({ ...VIEW_FILTERS['offers-sent'], limit: 1 }))
  return {
    todo: todo.isLoading || todo.isError ? undefined : todo.items.length,
    drafts: drafts.data?.total,
    'open-invoices': openInvoices.data?.total,
    'offers-sent': offersSent.data?.total,
  }
}
