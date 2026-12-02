// Import der Belege aus der alten App (v1.x):
//   - RxDB-JSON-Dump der Electron-App: `{ name, schemaHash, docs: [...] }`
//   - Dexie-Export (Schritt 1): `{ format: 'haustechnik-esterbauer-invoices', version: 2, documents: [...] }`
//   - (wie in der alten App) ein nacktes Array von Belegen
// Alte Belege: Beträge in Euro (Float), `amount` = Menge, Zeitstempel in Unix-Sekunden, `deletedAt` = -1
// wenn nicht gelöscht, Schema v0 ohne `tax`, Kunde als Freitext `{ name, address }`.
import type { z } from 'zod'

import { formatDate, isoDateInTimeZone } from './dates.ts'
import { calculateDocumentTotals } from './calc.ts'
import { eurosToCents, formatMoney, formatQuantity, hasMaxDecimals } from './money.ts'
import { derivePositionNumbers } from './positionNumbers.ts'
import { DocumentSchema } from './schemas.ts'
import type { AlternativeSchema, Document, DocumentInput, DocumentType, GroupSchema, PositionSchema } from './schemas.ts'
import { isUnit } from './units.ts'
import type { Unit } from './units.ts'

export const LEGACY_EXPORT_FORMAT = 'haustechnik-esterbauer-invoices'
export const LEGACY_EXPORT_VERSION = 2
export const LEGACY_DEFAULT_VAT_RATE = 20
/** Titel der Gruppe, die eingefügt wird, wenn Positionen vor der ersten Gruppe stehen. */
export const LEGACY_FALLBACK_GROUP_TITLE = 'Allgemein'

export type LegacyDumpFormat = 'RXDB_DUMP' | 'EXPORT_V2' | 'ARRAY'

export interface ImportedDocument {
  legacyId: string
  document: Document
  /** Hinweise zu Korrekturen/Annahmen beim Übernehmen (deutsch). */
  warnings: string[]
}

export interface SkippedLegacyDocument {
  /** Position im Dump (0-basiert). */
  index: number
  legacyId: string | null
  number: string | null
  reason: string
}

export interface LegacyImportResult {
  format: LegacyDumpFormat
  documents: ImportedDocument[]
  skipped: SkippedLegacyDocument[]
}

export interface LegacyImportOptions {
  /** Gelöschte Belege (deletedAt > 0 bzw. `_deleted`) mit `deletedAt` übernehmen statt überspringen. */
  includeDeleted?: boolean
  /** Fallback für fehlende Zeitstempel (ISO). Standard: jetzt. */
  now?: string
}

type Raw = Record<string, unknown>

const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value)

const str = (value: unknown): string => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value))

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim().replace(',', '.'))
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Unix-Sekunden (oder Millisekunden, oder ISO-String) → Date; `null` für -1/leer/ungültig. */
function toInstant(value: unknown): Date | null {
  const n = num(value)
  if (n !== null) {
    if (n <= 0) return null
    return new Date(n > 1e11 ? n : n * 1000)
  }
  if (typeof value === 'string') {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }
  return null
}

/** Erkennt das Format eines alten Exports; `null`, wenn unbekannt. */
export function detectLegacyFormat(dump: unknown): LegacyDumpFormat | null {
  if (Array.isArray(dump)) return 'ARRAY'
  if (!isRecord(dump)) return null
  if (dump.format === LEGACY_EXPORT_FORMAT && Array.isArray(dump.documents)) return 'EXPORT_V2'
  if (Array.isArray(dump.docs)) return 'RXDB_DUMP'
  return null
}

type AlternativeInput = z.input<typeof AlternativeSchema>
type PositionInput = z.input<typeof PositionSchema>
type GroupInput = z.input<typeof GroupSchema>

interface MapContext {
  warnings: string[]
  usedIds: Set<string>
}

function uniqueId(raw: unknown, fallback: string, ctx: MapContext, label: string): string {
  let id = str(raw).trim()
  if (id === '') {
    id = fallback
    ctx.warnings.push(`${label}: fehlende ID, neu vergeben (${fallback}).`)
  } else if (ctx.usedIds.has(id)) {
    const original = id
    id = fallback
    ctx.warnings.push(`${label}: doppelte ID ${original}, neu vergeben (${fallback}).`)
  }
  while (ctx.usedIds.has(id)) id = `${id}-x`
  ctx.usedIds.add(id)
  return id
}

function mapLine(raw: Raw, label: string, ctx: MapContext) {
  const price = num(raw.price)
  if (price === null) ctx.warnings.push(`${label}: Preis fehlt oder ist ungültig, 0 € angenommen.`)
  else if (!hasMaxDecimals(price, 2)) {
    ctx.warnings.push(`${label}: Preis ${price} hat mehr als 2 Nachkommastellen, auf ${formatMoney(eurosToCents(price))} gerundet.`)
  }
  const amount = num(raw.amount)
  let quantity = amount ?? 0
  if (amount === null) ctx.warnings.push(`${label}: Menge fehlt oder ist ungültig, 0 angenommen.`)
  else if (!hasMaxDecimals(amount, 3)) {
    quantity = Math.round(amount * 1000) / 1000
    ctx.warnings.push(`${label}: Menge ${amount} auf ${formatQuantity(quantity)} gerundet.`)
  }
  let unit: Unit = 'UNIT'
  if (isUnit(raw.unit)) unit = raw.unit
  else ctx.warnings.push(`${label}: unbekannte Einheit „${str(raw.unit)}“, „Einheit“ (UNIT) angenommen.`)
  return {
    title: str(raw.title),
    text: str(raw.text),
    quantity,
    unit,
    unitPriceCents: eurosToCents(price ?? 0),
    discountPercent: 0,
  }
}

function mapItems(rawItems: unknown, ctx: MapContext): { items: (GroupInput | PositionInput)[]; legacyPos: Map<string, string> } {
  const items: (GroupInput | PositionInput)[] = []
  const legacyPos = new Map<string, string>()
  if (rawItems !== undefined && !Array.isArray(rawItems)) ctx.warnings.push('Positionen sind keine Liste und wurden ignoriert.')
  const list = Array.isArray(rawItems) ? rawItems : []

  list.forEach((raw, index) => {
    const label = `Position ${index + 1}`
    if (!isRecord(raw)) {
      ctx.warnings.push(`${label}: ungültiger Eintrag ignoriert.`)
      return
    }
    const id = uniqueId(raw.id, `item-${index + 1}`, ctx, label)
    if (typeof raw.pos === 'string' && raw.pos !== '') legacyPos.set(id, raw.pos)
    if (raw.type === 'GROUP') {
      items.push({ id, type: 'GROUP', title: str(raw.title) })
      return
    }
    if (raw.type !== 'POSITION') ctx.warnings.push(`${label}: unbekannter Typ „${str(raw.type)}“, als Position übernommen.`)
    const rawAlternatives = Array.isArray(raw.alternatives) ? raw.alternatives : []
    const alternatives: AlternativeInput[] = []
    rawAlternatives.forEach((rawAlt, altIndex) => {
      const altLabel = `${label}, Alternative ${altIndex + 1}`
      if (!isRecord(rawAlt)) {
        ctx.warnings.push(`${altLabel}: ungültiger Eintrag ignoriert.`)
        return
      }
      const altId = uniqueId(rawAlt.id, `${id}-alt-${altIndex + 1}`, ctx, altLabel)
      alternatives.push({ id: altId, ...mapLine(rawAlt, altLabel, ctx) })
    })
    items.push({ id, type: 'POSITION', ...mapLine(raw, label, ctx), alternatives })
  })

  // Regel: Gibt es Gruppen, muss das erste Element eine Gruppe sein.
  if (items.some((item) => item.type === 'GROUP') && items[0]?.type !== 'GROUP') {
    let id = 'group-0'
    while (ctx.usedIds.has(id)) id = `${id}-x`
    ctx.usedIds.add(id)
    items.unshift({ id, type: 'GROUP', title: LEGACY_FALLBACK_GROUP_TITLE })
    ctx.warnings.push(`Positionen vor der ersten Gruppe in neue Gruppe „${LEGACY_FALLBACK_GROUP_TITLE}“ verschoben.`)
  }
  return { items, legacyPos }
}

type MapResult = { ok: true; legacyId: string; document: Document; warnings: string[] } | { ok: false; legacyId: string | null; number: string | null; reason: string }

/** Einen alten Beleg ins neue Modell übertragen. */
export function mapLegacyDocument(raw: unknown, options: LegacyImportOptions & { index?: number } = {}): MapResult {
  const index = options.index ?? 0
  if (!isRecord(raw)) return { ok: false, legacyId: null, number: null, reason: 'Kein Beleg-Objekt.' }

  const warnings: string[] = []
  const legacyId = str(raw.id).trim() || str(raw._id).trim() || null
  const number = str(raw.documentId).trim() || null

  const deletedAt = toInstant(raw.deletedAt)
  const deleted = deletedAt !== null || raw._deleted === true
  if (deleted && !options.includeDeleted) {
    const when = deletedAt ? ` am ${formatDate(isoDateInTimeZone(deletedAt))}` : ''
    return { ok: false, legacyId, number, reason: `Beleg wurde${when} gelöscht.` }
  }

  let type: DocumentType
  if (raw.type === 'OFFER' || raw.type === 'INVOICE') type = raw.type
  else {
    type = 'INVOICE'
    warnings.push(`Unbekannte Belegart „${str(raw.type)}“, als Rechnung übernommen.`)
  }

  const now = options.now ?? new Date().toISOString()
  const created = toInstant(raw.createdAt)
  const updated = toInstant(raw.updatedAt)
  let date = toInstant(raw.date)
  if (!date) {
    date = created ?? updated ?? new Date(now)
    warnings.push(`Belegdatum fehlt, ${formatDate(isoDateInTimeZone(date))} angenommen.`)
  }

  let vatRate = num(raw.tax)
  if (raw.tax === undefined || raw.tax === null) {
    vatRate = LEGACY_DEFAULT_VAT_RATE
    warnings.push(`USt.-Satz fehlte (altes Schema), ${LEGACY_DEFAULT_VAT_RATE} % angenommen.`)
  } else if (vatRate === null || vatRate < 0 || vatRate > 100 || !hasMaxDecimals(vatRate, 2)) {
    warnings.push(`Ungültiger USt.-Satz „${str(raw.tax)}“, ${LEGACY_DEFAULT_VAT_RATE} % angenommen.`)
    vatRate = LEGACY_DEFAULT_VAT_RATE
  }

  const customer = isRecord(raw.customer) ? raw.customer : {}
  if (!isRecord(raw.customer)) warnings.push('Kunde fehlt.')

  const ctx: MapContext = { warnings, usedIds: new Set() }
  const { items, legacyPos } = mapItems(raw.positions, ctx)

  const input: DocumentInput = {
    id: legacyId ?? `legacy-${index + 1}`,
    type,
    status: number ? 'SENT' : 'DRAFT',
    number,
    date: isoDateInTimeZone(date),
    customer: { name: str(customer.name), address: str(customer.address) },
    subject: str(raw.subject),
    headline: str(raw.headline),
    headerText: str(raw.headerText),
    footerText: str(raw.footerText),
    vatRate,
    discountPercent: 0,
    items,
    createdAt: (created ?? date).toISOString(),
    updatedAt: (updated ?? created ?? date).toISOString(),
    deletedAt: deleted ? (deletedAt ?? updated ?? new Date(now)).toISOString() : null,
  }

  const parsed = DocumentSchema.safeParse(input)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
    return { ok: false, legacyId, number, reason: `Ungültig nach Umwandlung: ${issues}` }
  }
  const document = parsed.data

  // Positionsnummern werden neu abgeleitet – Abweichungen melden.
  const derived = derivePositionNumbers(document.items)
  for (const [id, oldPos] of legacyPos) {
    const newPos = derived.get(id)
    if (newPos !== undefined && newPos !== oldPos) warnings.push(`Positionsnummer „${oldPos}“ ist jetzt „${newPos}“.`)
  }

  // Gespeicherte Nettosumme der alten App (Float, ungerundet) mit der neuen Berechnung vergleichen.
  const legacyAmount = num(raw.amount)
  if (legacyAmount !== null) {
    const { positionsSumCents } = calculateDocumentTotals(document)
    const legacyCents = eurosToCents(legacyAmount)
    if (legacyCents !== positionsSumCents) {
      warnings.push(
        `Nettosumme laut Altdaten ${formatMoney(legacyCents)}, neu berechnet ${formatMoney(positionsSumCents)} (Rundung je Position).`,
      )
    }
  }

  return { ok: true, legacyId: document.id, document, warnings }
}

/**
 * Importiert einen alten Export (Objekt oder JSON-String). Gelöschte und ungültige Belege landen in
 * `skipped`; übernommene Belege tragen ihre Hinweise in `warnings`. Wirft nur bei unbekanntem Format.
 */
export function importLegacyDump(dump: unknown, options: LegacyImportOptions = {}): LegacyImportResult {
  const json: unknown = typeof dump === 'string' ? JSON.parse(dump) : dump
  const format = detectLegacyFormat(json)
  if (!format) throw new Error('Unbekanntes Export-Format')

  let docs: unknown[]
  if (format === 'ARRAY') docs = json as unknown[]
  else if (format === 'EXPORT_V2') {
    const record = json as Raw
    const version = num(record.version)
    if (version !== null && version > LEGACY_EXPORT_VERSION) {
      throw new Error(`Export-Version ${version} wird nicht unterstützt (bis ${LEGACY_EXPORT_VERSION}).`)
    }
    docs = record.documents as unknown[]
  } else docs = (json as Raw).docs as unknown[]

  const result: LegacyImportResult = { format, documents: [], skipped: [] }
  const seenIds = new Set<string>()
  docs.forEach((raw, index) => {
    const mapped = mapLegacyDocument(raw, { ...options, index })
    if (!mapped.ok) {
      result.skipped.push({ index, legacyId: mapped.legacyId, number: mapped.number, reason: mapped.reason })
      return
    }
    if (seenIds.has(mapped.document.id)) {
      result.skipped.push({
        index,
        legacyId: mapped.legacyId,
        number: mapped.document.number,
        reason: `Doppelte Beleg-ID ${mapped.document.id}.`,
      })
      return
    }
    seenIds.add(mapped.document.id)
    result.documents.push({ legacyId: mapped.legacyId, document: mapped.document, warnings: mapped.warnings })
  })
  return result
}
