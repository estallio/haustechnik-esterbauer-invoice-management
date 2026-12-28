// Display helpers. Money and dates are formatted by @hte/shared (same format as the PDF); this file only adds UI
// variants (short dates, relative days). No money arithmetic here.
import { DOCUMENT_TYPE_LABELS, formatDate, formatMoney, isoDateInTimeZone } from '@hte/shared'
import type { DocumentType } from '@hte/shared'

export { formatDate, formatMoney }

/** Today in Vienna as `YYYY-MM-DD`. */
export const today = (): string => isoDateInTimeZone(new Date())

/** `2026-11-24` → `24.11.` (current year) or `24.11.2025`. */
export function formatShortDate(isoDate: string, reference = today()): string {
  const full = formatDate(isoDate)
  return isoDate.slice(0, 4) === reference.slice(0, 4) ? full.slice(0, 6) : full
}

/** Whole days from `from` to `to` (calendar dates). */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)))
  const b = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)))
  return Math.round((b - a) / 86_400_000)
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(Date.UTC(Number(isoDate.slice(0, 4)), Number(isoDate.slice(5, 7)) - 1, Number(isoDate.slice(8, 10)) + days))
  return d.toISOString().slice(0, 10)
}

const MONTHS = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']

/** `2026-11-24` → `November 2026` (Austrian month names). */
export function monthLabel(isoDate: string): string {
  return `${MONTHS[Number(isoDate.slice(5, 7)) - 1]} ${isoDate.slice(0, 4)}`
}

/** Calendar date of a timestamp in Vienna: `2026-12-01T23:30:00Z` → `02.12.2026`. */
export const formatDateOf = (iso: string): string => formatDate(isoDateInTimeZone(iso))

/** `2026-12-02T09:42:00Z` → `02.12.2026, 10:42` (Vienna). */
export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('de-AT', {
    timeZone: 'Europe/Vienna',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso))
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('de-AT', { maximumFractionDigits: 0 })} KB`
  return `${(bytes / 1024 / 1024).toLocaleString('de-AT', { maximumFractionDigits: 1 })} MB`
}

/** „Angebot 2026-018“ / „Rechnung (Entwurf)“ */
export function documentName(doc: { type: DocumentType; number: string | null }): string {
  return `${DOCUMENT_TYPE_LABELS[doc.type]} ${doc.number ?? '(ohne Nummer)'}`
}

/** Short customer name for tab titles: „Familie Anna und Thomas Berger“ → „Berger“. */
export function shortName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return ''
  if (/\b(GmbH|AG|KG|OG|e\.U\.|Gemeinde|WEG|GesmbH)\b/.test(trimmed)) return trimmed.length > 26 ? `${trimmed.slice(0, 25)}…` : trimmed
  const words = trimmed.replace(/[,(].*$/, '').split(/\s+/)
  return words[words.length - 1] ?? trimmed
}

/** Place of a multi-line address: „Lindenweg 12\n4060 Leonding“ → „Leonding“. */
export function placeOf(address: string): string {
  const lines = address
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const last = lines[lines.length - 1] ?? ''
  return last.replace(/^(A-)?\d{4,5}\s+/, '')
}

export const oneLine = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(', ')
