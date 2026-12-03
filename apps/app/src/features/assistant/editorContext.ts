// Summary of the document open in the active tab, sent with every chat request (not stored): id, type, customer, totals
// and the lines with position numbers and ids – so „ändere Position 2.3 auf 5 Stück“ works. Unsaved edits included;
// (what the user sees).
import { calculateDocumentTotals, formatMoney, unitText } from '@hte/shared'
import type { EditorContext } from '@hte/shared'
import { getEditor } from '@/features/editor/editorStore'
import { positionIndex } from './editorActions'

const MAX_LINES = 300

export function editorContextFor(documentId: string): EditorContext | undefined {
  const editor = getEditor(documentId)
  if (!editor) return undefined
  const { base, selectedId, draft } = editor.state
  const totals = calculateDocumentTotals({ items: draft.items, vatRate: draft.vatRate, discountPercent: draft.discountPercent, reverseCharge: draft.reverseCharge })
  const lineTotals = new Map<string, number>()
  for (const p of totals.positions) {
    lineTotals.set(p.id, p.lineTotalCents)
    for (const a of p.alternatives) lineTotals.set(a.id, a.lineTotalCents)
  }
  const posOf = new Map([...positionIndex(draft.items).entries()].map(([pos, id]) => [id, pos]))
  const lines: EditorContext['items'] = []
  for (const item of draft.items) {
    if (item.type === 'GROUP') {
      lines.push({ id: item.id, pos: posOf.get(item.id) ?? '', kind: 'group', title: item.title })
      continue
    }
    for (const [kind, line] of [['position', item] as const, ...item.alternatives.map((a) => ['alternative', a] as const)]) {
      lines.push({
        id: line.id,
        pos: posOf.get(line.id) ?? '',
        kind,
        title: line.title,
        quantity: line.quantity,
        unit: unitText(line.unit, line.quantity),
        price: formatMoney(line.unitPriceCents),
        ...(line.discountPercent ? { discountPercent: line.discountPercent } : {}),
        total: formatMoney(lineTotals.get(line.id) ?? 0),
      })
    }
  }
  return {
    documentId: base.id,
    type: draft.type,
    number: draft.number,
    status: draft.status,
    issued: base.issuedAt !== null,
    customerId: draft.customerId,
    customerName: draft.customer.name.split('\n')[0] ?? '',
    siteName: draft.site?.name ?? null,
    subject: draft.subject,
    headerText: draft.headerText.slice(0, 4000),
    footerText: draft.footerText.slice(0, 4000),
    date: draft.date,
    ...(draft.type === 'OFFER' ? { validUntil: draft.validUntil } : {}),
    vatRate: draft.vatRate,
    discountPercent: draft.discountPercent,
    netTotal: formatMoney(totals.netCents),
    grossTotal: formatMoney(totals.grossCents),
    selected: selectedId ? (posOf.get(selectedId) ?? selectedId) : null,
    items: lines.slice(0, MAX_LINES),
    ...(lines.length > MAX_LINES ? { truncated: true } : {}),
  }
}
