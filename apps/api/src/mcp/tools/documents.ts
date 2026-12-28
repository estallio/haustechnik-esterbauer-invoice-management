// Tools for offers and invoices. MCP tools always act as agent (see `services/permissions.ts`): create drafts, edit and
// delete only drafts that were never issued (no number changes, status only DRAFT), issue.
// The services enforce this inside their transactions; the tool schemas just don't offer the rest.
import { DocumentTypeSchema, formatMoney } from '@hte/shared'
import { z } from 'zod'
import { copyItemsFromDocument, groupDocumentItems, setDocumentDiscount } from '../../services/assist.ts'
import {
  calculateTotalsPreview,
  convertOffer,
  createDocument,
  deleteDocument,
  duplicateDocument,
  getDocumentChecks,
  getDocumentResult,
  listDocuments,
  updateDocument,
} from '../../services/documents.ts'
import { issueDocument } from '../../services/issue.ts'
import { getIssuedPdf, issuedPdfPath, previewPdfPath, renderPreviewPdf } from '../../services/pdf.ts'
import {
  ConvertInputSchema,
  ConvertResultSchema,
  CopyItemsInputSchema,
  DiscountInputSchema,
  DocumentChecksResultSchema,
  DocumentDeleteResultSchema,
  DocumentListFilterSchema,
  DocumentListResultSchema,
  DocumentResultSchema,
  DocumentUpdateInputSchema,
  DuplicateInputSchema,
  FileInfoSchema,
  GroupItemsInputSchema,
  IssueInputSchema,
  OfferCreateInputSchema,
  PdfInfoSchema,
  TotalsPreviewInputSchema,
  TotalsPreviewSchema,
} from '../../services/schemas.ts'
import type { DocumentCreateInput, DocumentListResult, DocumentResult, DocumentUpdateInput } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule, ToolOutput } from '../tool.ts'
import { checksText, documentDetailText, documentLine, documentText } from './format.ts'

const idField = z.string().min(1).describe('ID des Belegs (aus search_documents)')

const ListInput = DocumentListFilterSchema

/** Text of a document result: document line and checks. */
export const resultText = (prefix: string, result: DocumentResult) => `${prefix}${documentText(result.document)}${checksText(result.checks)}`

/** PDF as embedded resource plus metadata. */
function pdfOutput(uri: string, downloadPath: string, pdf: Uint8Array, filename: string) {
  return {
    info: { filename, mimeType: 'application/pdf' as const, sizeBytes: pdf.length, downloadPath },
    extra: [
      { type: 'resource', resource: { uri, mimeType: 'application/pdf', blob: Buffer.from(pdf).toString('base64') } },
    ] satisfies ToolOutput<unknown>['extra'],
  }
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`

const CreateInput = OfferCreateInputSchema.omit({ type: true, status: true, number: true }).extend({
  type: DocumentTypeSchema.describe('OFFER = Angebot, INVOICE = Rechnung'),
})

const UpdateInput = DocumentUpdateInputSchema.omit({ status: true, number: true, confirm: true, reason: true }).extend({
  id: idField,
  status: z.literal('DRAFT').optional().describe('Nur DRAFT (In Arbeit) – andere Status setzen Menschen in der App'),
})

/**
 * Sums of the listed documents (cent-exact, from the stored totals) – the assistant never adds amounts itself, e.g. for
 * „Wie viel Umsatz im November?“. Issued invoices separately (= revenue); only when every hit is listed.
 */
function sumText(result: DocumentListResult): string {
  if (result.items.length < 2 || result.items.length < result.total) return ''
  const sum = (docs: DocumentListResult['items']) => ({
    net: docs.reduce((n, d) => n + d.totals.netCents, 0),
    gross: docs.reduce((n, d) => n + d.totals.grossCents, 0),
  })
  const all = sum(result.items)
  const issued = result.items.filter((d) => d.type === 'INVOICE' && d.issuedAt !== null)
  const lines = [`Summe aller ${result.items.length}: ${formatMoney(all.net)} netto, ${formatMoney(all.gross)} brutto.`]
  if (issued.length > 0 && issued.length < result.items.length) {
    const s = sum(issued)
    lines.push(`Davon ${issued.length} ausgestellte Rechnungen (Umsatz): ${formatMoney(s.net)} netto, ${formatMoney(s.gross)} brutto.`)
  }
  return `\n${lines.join('\n')}`
}

export const documentTools: ToolModule = (server, ctx) => {
  defineTool(
    server,
    {
      name: 'search_documents',
      title: 'Belege suchen',
      description:
        'Sucht Angebote und Rechnungen (neueste zuerst). `q` sucht alle Wörter in Nummer, Kunde, Betreff, Projekt, Überschrift und Positionen. ' +
        'Beträge sind in Cent.',
      input: ListInput,
      output: DocumentListResultSchema,
      readOnly: true,
    },
    async (args) => {
      const result = await listDocuments(ctx, args)
      const lines = result.items.map((doc) => `- ${documentLine(doc)}`)
      const text = `${result.total} Belege gefunden${result.items.length < result.total ? `, ${result.items.length} angezeigt (ab ${result.offset})` : ''}.${lines.length ? `\n${lines.join('\n')}` : ''}${sumText(result)}`
      return { data: result, text }
    },
  )

  defineTool(
    server,
    {
      name: 'get_document',
      title: 'Beleg laden',
      description:
        'Lädt einen Beleg vollständig (Kopf, Kunde, Standort, Positionen mit IDs, Alternativen, Summen, Version, `issuedAt`) mit ' +
        'seinen Prüfungen (`checks`). Die Version wird für Änderungen benötigt.',
      input: z.object({ id: idField }),
      output: DocumentResultSchema,
      readOnly: true,
    },
    async ({ id }) => {
      const result = await getDocumentResult(ctx, id)
      return { data: result, text: `${documentDetailText(result.document)}${checksText(result.checks)}` }
    },
  )

  defineTool(
    server,
    {
      name: 'create_document',
      title: 'Beleg anlegen (Entwurf)',
      description:
        'Legt einen Angebots- oder Rechnungs-ENTWURF an. Nummern vergibt das System: Angebote beim Anlegen, Rechnungen erst beim Ausstellen ' +
        '(laut Nummernkreis, siehe get_number_ranges). ' +
        'Fehlende Felder bekommen die Standardwerte (20 % USt., Standardtexte). Kunde: entweder `customerId` (Kundenstamm, siehe search_customers) ' +
        'oder `customer` (Name, Anschrift, …); Standort optional per `siteId` (siehe list_customer_sites; setzt auch den Kunden). ' +
        'Positionen und Gruppen in `items` (Beträge in Cent); bei Gruppen sollte das erste Element eine Gruppe sein. `reverseCharge` weglassen. ' +
        'Die Antwort enthält Prüfungen (`checks`), z. B. fehlendes Leistungsdatum (Warnung) oder fehlende UID des Empfängers – Speichern scheitert nie daran.',
      input: CreateInput,
      output: DocumentResultSchema,
    },
    async (args) => {
      const result = await createDocument(ctx, { ...args, status: 'DRAFT' } as DocumentCreateInput)
      return { data: result, text: resultText('Entwurf angelegt: ', result) }
    },
  )

  defineTool(
    server,
    {
      name: 'update_document',
      title: 'Beleg ändern',
      description:
        'Ändert nur die übergebenen Felder eines Belegs (`items` ersetzt alle Positionen). `version` ist erforderlich (aus get_document); ' +
        'bei Versionskonflikt den Beleg neu laden. Nur Entwürfe (DRAFT), die nie ausgestellt wurden, sind änderbar; Nummern und Status ' +
        'ändern Menschen in der App. Prüfungen (Pflichtangaben, …) stehen in `checks`.',
      input: UpdateInput,
      output: DocumentResultSchema,
    },
    async ({ id, ...changes }) => {
      // Agent rules (draft, never exported, no number, status DRAFT) are checked by the service on the locked row.
      const result = await updateDocument(ctx, id, changes as DocumentUpdateInput)
      return { data: result, text: resultText('Beleg geändert: ', result) }
    },
  )

  defineTool(
    server,
    {
      name: 'duplicate_document',
      title: 'Beleg duplizieren',
      description:
        'Kopiert einen Beleg als neuen Entwurf (Datum: heute, sofern nicht angegeben). Angebote bekommen eine neue Nummer, ' +
        'Rechnungen erst beim Ausstellen. Leistungszeitraum und „Gültig bis“ werden nicht übernommen – bei Bedarf neu setzen.',
      input: DuplicateInputSchema.extend({ id: idField }),
      output: DocumentResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await duplicateDocument(ctx, id, input)
      return { data: result, text: resultText('Kopie angelegt: ', result) }
    },
  )

  defineTool(
    server,
    {
      name: 'convert_offer_to_invoice',
      title: 'Angebot in Rechnung umwandeln',
      description:
        'Erzeugt aus einem Angebot einen Rechnungs-ENTWURF (ohne Nummer – die wird beim Ausstellen vergeben) und setzt das Angebot auf ' +
        '„Verrechnet“. `selection` ordnet je Position (Positions-ID) die vom Kunden gewählte Alternative (Alternativ-ID) zu; ' +
        '`null` oder fehlend = ursprüngliche Position. Die Rechnung enthält keine Alternativen. Mehrfaches Umwandeln ist möglich ' +
        '(erzeugt jeweils eine weitere Rechnung; Positionen danach mit update_document anpassen).',
      input: ConvertInputSchema.extend({ id: z.string().min(1).describe('ID des Angebots') }),
      output: ConvertResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await convertOffer(ctx, id, input)
      return {
        data: result,
        text: `Rechnung angelegt: ${documentText(result.invoice)}\nAngebot ${result.offer.number ?? result.offer.id} ist jetzt „${result.offer.statusLabel}“.${checksText(result.checks)}`,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'check_document',
      title: 'Beleg prüfen',
      description:
        'Prüft einen Beleg (Pflichtangaben, Positionen, Gruppenregel, Rabatte, Summen, Nummer, Status, Firmendaten) und liefert die Prüfungen mit ' +
        'Schweregrad info (Hinweis), warning (Warnung) oder error (Fehler). Fehler verhindern das Ausstellen, nie das Speichern. ' +
        '`issuable` = false, wenn ein Fehler vorliegt.',
      input: z.object({ id: idField }),
      output: DocumentChecksResultSchema,
      readOnly: true,
    },
    async ({ id }) => {
      const result = await getDocumentChecks(ctx, id)
      const summary = result.checks.length === 0 ? 'Keine Befunde.' : `${result.checks.length} Befunde.`
      return {
        data: result,
        text: `${summary} ${result.issuable ? 'Ausstellen möglich.' : 'Ausstellen nicht möglich (Fehler).'}${checksText(result.checks)}`,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'issue_document',
      title: 'Beleg ausstellen (Rechnung ausstellen)',
      description:
        'Stellt einen Beleg aus: erzeugt das ENDGÜLTIGE PDF und fixiert es (gespeichert als Datei, unveränderlich), vergibt die nächste Nummer aus ' +
        'dem Nummernkreis (falls noch keine gesetzt ist – bei Rechnungen der Normalfall) und setzt den Status von DRAFT auf SENT ' +
        '(„Beim Kunden“ bzw. „Wartet auf Zahlung“). Das PDF kommt als eingebettete Ressource (Base64). Prüfungen mit Schweregrad error ' +
        'verhindern das Ausstellen (Tool-Fehler mit der Liste). Nur aufrufen, wenn der Benutzer den Beleg wirklich ausstellen will – die ' +
        'Rechnungsnummer ist danach dauerhaft vergeben. Zum Ansehen ohne Ausstellen: preview_document_pdf.',
      input: IssueInputSchema.extend({ id: idField }),
      output: DocumentResultSchema.extend({ file: FileInfoSchema }),
    },
    async ({ id, ...input }) => {
      const { pdf, ...result } = await issueDocument(ctx, id, input)
      const out = pdfOutput(`hte://files/${result.file.id}`, result.file.downloadPath, pdf.pdf, pdf.filename)
      return {
        data: result,
        text: `${resultText('Ausgestellt: ', result)}\nPDF (fixiert): ${pdf.filename} (${kb(pdf.pdf.length)}) [Datei-ID: ${result.file.id}].`,
        extra: out.extra,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'calculate_totals',
      title: 'Summen berechnen',
      description:
        'Berechnet Summen für Positionen, ohne etwas zu speichern (Vorschau): Zeilen-, Gruppen-, Netto-, USt.- und Bruttosummen inkl. Rabatten; ' +
        'Alternativen zählen nicht zur Summe, zeigen aber den Mehr-/Minderpreis. Beträge in Cent. Gleiche Berechnung wie bei gespeicherten Belegen.',
      input: TotalsPreviewInputSchema,
      output: TotalsPreviewSchema,
      readOnly: true,
    },
    ({ items, vatRate, discountPercent, reverseCharge }) => {
      const result = calculateTotalsPreview({ items, vatRate, discountPercent, reverseCharge })
      const t = result.totals
      return {
        data: result,
        text: `Positionen ${formatMoney(t.positionsSumCents)}, Rabatt −${formatMoney(t.discountCents)}, Netto ${formatMoney(t.netCents)}, USt. ${formatMoney(t.vatCents)}, Brutto ${formatMoney(t.grossCents)}.`,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'preview_document_pdf',
      title: 'PDF-Vorschau',
      description:
        'Erzeugt eine PDF-VORSCHAU des aktuellen Stands eines Belegs (jeder Beleg, jeder Status; Entwürfe ohne Nummer). Ändert nichts, ' +
        'stellt NICHT aus und speichert nichts. Das PDF kommt als eingebettete Ressource (Base64, application/pdf).',
      input: z.object({ id: idField }),
      output: PdfInfoSchema,
      readOnly: true,
    },
    async ({ id }) => {
      const pdf = await renderPreviewPdf(ctx, id)
      const out = pdfOutput(`hte://documents/${id}/preview.pdf`, previewPdfPath(id), pdf.pdf, pdf.filename)
      return { data: out.info, text: `PDF-Vorschau erstellt: ${pdf.filename} (${kb(pdf.pdf.length)}).`, extra: out.extra }
    },
  )

  defineTool(
    server,
    {
      name: 'get_issued_pdf',
      title: 'Ausgestelltes PDF',
      description:
        'Liefert das beim Ausstellen fixierte PDF eines Belegs (so wie ausgestellt; beim letzten Ausstellen). Fehler, wenn der Beleg noch ' +
        'nicht ausgestellt wurde – dann preview_document_pdf verwenden. Eingebettete Ressource (Base64).',
      input: z.object({ id: idField }),
      output: PdfInfoSchema.extend({ fileId: z.string() }),
      readOnly: true,
    },
    async ({ id }) => {
      const { pdf, filename, file } = await getIssuedPdf(ctx, id)
      const out = pdfOutput(`hte://files/${file.id}`, issuedPdfPath(id), pdf, filename)
      return {
        data: { ...out.info, fileId: file.id },
        text: `Ausgestelltes PDF: ${filename} (${kb(pdf.length)}), ausgestellt am ${file.createdAt}.`,
        extra: out.extra,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'delete_document',
      title: 'Entwurf löschen',
      description:
        'Löscht einen Beleg ENDGÜLTIG (mit seinen hochgeladenen Dateien). Agents dürfen nur Entwürfe (DRAFT) löschen, die nie ausgestellt ' +
        'wurden. Wird dadurch eine Nummer frei (z. B. Angebotsnummer), meldet die Antwort das (`NUMBER_FREED`). Nur auf ausdrücklichen ' +
        'Wunsch des Benutzers aufrufen.',
      input: z.object({ id: idField, version: z.int().positive().optional().describe('Erwartete Version (empfohlen)') }),
      output: DocumentDeleteResultSchema,
      destructive: true,
    },
    async ({ id, version }) => {
      const result = await deleteDocument(ctx, id, version === undefined ? {} : { version })
      return { data: result, text: `Gelöscht: ${documentText(result.document)}${checksText(result.checks)}` }
    },
  )

  defineTool(
    server,
    {
      name: 'set_document_discount',
      title: 'Belegrabatt setzen',
      description:
        'Setzt den Rabatt auf den ganzen Beleg in Prozent (vor USt.; 0 = kein Rabatt). Nur nie ausgestellte Entwürfe. `version` aus get_document.',
      input: DiscountInputSchema.extend({ id: idField }),
      output: DocumentResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await setDocumentDiscount(ctx, id, input)
      const t = result.document.totals
      return {
        data: result,
        text: resultText(`Belegrabatt ${result.document.discountPercent} % (−${formatMoney(t.discountCents)}): `, result),
      }
    },
  )

  defineTool(
    server,
    {
      name: 'convert_items_to_groups',
      title: 'In Gruppen umwandeln',
      description:
        'Macht aus einem Beleg ohne Gruppen einen mit Gruppen: `groups` = Liste aus Titel und Positions-IDs (aus get_document); nicht ' +
        'zugeordnete Positionen kommen in eine Gruppe `defaultTitle` („Allgemein“). Ohne `groups` eine Gruppe mit allen Positionen. ' +
        'Positionen behalten IDs und Reihenfolge (Gruppen stehen an der Stelle ihrer ersten Position). Nur nie ausgestellte Entwürfe.',
      input: GroupItemsInputSchema.extend({ id: idField }),
      output: DocumentResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await groupDocumentItems(ctx, id, input)
      const groups = result.document.items.filter((item) => item.type === 'GROUP').map((item) => `„${item.title}“`)
      return { data: result, text: resultText(`Gruppen angelegt (${groups.join(', ')}): `, result) }
    },
  )

  defineTool(
    server,
    {
      name: 'copy_items',
      title: 'Positionen übernehmen',
      description:
        'Kopiert Gruppen (samt Positionen), Positionen und Alternativen (werden zu Positionen) aus einem anderen Beleg (`sourceId`) in diesen ' +
        'Entwurf – mit neuen IDs, am Ende oder an `insertAt`. Ohne `itemIds` alles. Optional Einleitungs-/Schlusstext (`copyTexts`). ' +
        'Passende Quellen findet search_items bzw. search_documents. Nur nie ausgestellte Entwürfe als Ziel; `version` des Ziels aus get_document.',
      input: CopyItemsInputSchema.extend({ id: idField.describe('ID des Zielbelegs (Entwurf)') }),
      output: DocumentResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await copyItemsFromDocument(ctx, id, input)
      return { data: result, text: resultText('Übernommen: ', result) }
    },
  )
}
