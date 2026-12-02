// Tools for offers and invoices. Agents only create drafts and may only set the status DRAFT or SENT.
import { DocumentTypeSchema, formatMoney } from '@hte/shared'
import { z } from 'zod'
import { ServiceError } from '../../services/errors.ts'
import {
  calculateTotalsPreview,
  convertOffer,
  createDocument,
  duplicateDocument,
  getDocument,
  getDocumentChecks,
  getDocumentResult,
  listDocuments,
  updateDocument,
} from '../../services/documents.ts'
import { exportDocument, pdfDownloadPath } from '../../services/export.ts'
import { renderDocumentPdf } from '../../services/pdf.ts'
import type { RenderedPdf } from '../../services/pdf.ts'
import {
  ConvertInputSchema,
  ConvertResultSchema,
  DocumentChecksResultSchema,
  DocumentListFilterSchema,
  DocumentListResultSchema,
  DocumentResultSchema,
  DocumentUpdateInputSchema,
  DuplicateInputSchema,
  ExportInputSchema,
  OfferCreateInputSchema,
  PdfInfoSchema,
  TotalsPreviewInputSchema,
  TotalsPreviewSchema,
} from '../../services/schemas.ts'
import type { DocumentCreateInput, DocumentResult, DocumentUpdateInput } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule, ToolOutput } from '../tool.ts'
import { checksText, documentLine, documentText, invoicingText } from './format.ts'

const idField = z.string().min(1).describe('ID des Belegs (aus search_documents)')

/** Statuses an agent may set; everything else (accepted, paid, cancelled, …) is done by people in the app. */
const AGENT_STATUSES = ['DRAFT', 'SENT'] as const

const ListInput = DocumentListFilterSchema

/** Text of a document result: document line, invoices of an offer, checks. */
const resultText = (prefix: string, result: DocumentResult) =>
  `${prefix}${documentText(result.document)}${invoicingText(result.invoicing)}${checksText(result.checks)}`

/** PDF as embedded resource plus metadata. */
function pdfOutput(id: string, { pdf, filename }: RenderedPdf) {
  const uri = `hte://documents/${id}/pdf`
  return {
    info: { filename, mimeType: 'application/pdf' as const, sizeBytes: pdf.length, downloadPath: pdfDownloadPath(id) },
    uri,
    extra: [
      { type: 'resource', resource: { uri, mimeType: 'application/pdf', blob: Buffer.from(pdf).toString('base64') } },
    ] satisfies ToolOutput<unknown>['extra'],
  }
}

const CreateInput = OfferCreateInputSchema.omit({ type: true, status: true, number: true }).extend({
  type: DocumentTypeSchema.describe('OFFER = Angebot, INVOICE = Rechnung'),
})

const UpdateInput = DocumentUpdateInputSchema.omit({ status: true, number: true }).extend({
  id: idField,
  status: z.enum(AGENT_STATUSES).optional().describe('Nur DRAFT (In Arbeit) oder SENT (Beim Kunden / Wartet auf Zahlung)'),
  number: z.string().trim().min(1).optional().describe('Nummer manuell setzen; die Antwort enthält Hinweise (Lücke, Reihenfolge, Jahr, Format)'),
})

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
      const text = `${result.total} Belege gefunden${result.items.length < result.total ? `, ${result.items.length} angezeigt (ab ${result.offset})` : ''}.${lines.length ? `\n${lines.join('\n')}` : ''}`
      return { data: result, text }
    },
  )

  defineTool(
    server,
    {
      name: 'get_document',
      title: 'Beleg laden',
      description:
        'Lädt einen Beleg vollständig (Kopf, Kunde, Positionen mit IDs, Alternativen, Summen, Version) mit seinen Prüfungen (`checks`). ' +
        'Bei Angeboten zusätzlich `invoicing`: die daraus erzeugten Rechnungen und der bereits verrechnete Betrag. ' +
        'Die Version wird für update_document benötigt.',
      input: z.object({ id: idField }),
      output: DocumentResultSchema,
      readOnly: true,
    },
    async ({ id }) => {
      const result = await getDocumentResult(ctx, id)
      return { data: result, text: resultText('', result) }
    },
  )

  defineTool(
    server,
    {
      name: 'create_document',
      title: 'Beleg anlegen (Entwurf)',
      description:
        'Legt einen Angebots- oder Rechnungs-ENTWURF an. Nummern vergibt das System: Angebote beim Anlegen, Rechnungen erst beim Export ' +
        '(export_document; laut Nummernkreis, siehe get_number_ranges). ' +
        'Fehlende Felder bekommen die Standardwerte (20 % USt., Standardtexte). Kunde: entweder `customerId` (Kundenstamm, siehe search_customers) ' +
        'oder `customer` (Name, Anschrift, …). Positionen und Gruppen in `items` (Beträge in Cent); ' +
        'bei Gruppen sollte das erste Element eine Gruppe sein. Die Antwort enthält Prüfungen (`checks`), z. B. fehlendes Leistungsdatum ' +
        'oder fehlende UID des Empfängers – Speichern scheitert nie daran.',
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
        'bei Versionskonflikt den Beleg neu laden. Der Status darf nur auf DRAFT oder SENT gesetzt werden, und nur Belege mit diesem Status ' +
        'sind änderbar. Prüfungen (geänderte Nummer, Pflichtangaben, …) stehen in `checks`.',
      input: UpdateInput,
      output: DocumentResultSchema,
    },
    async ({ id, ...changes }) => {
      const current = await getDocument(ctx, id)
      if (!(AGENT_STATUSES as readonly string[]).includes(current.status)) {
        throw new ServiceError(
          'conflict',
          `Der Beleg ist „${current.statusLabel}“ und kann per Agent nicht mehr geändert werden. Bitte in der App ändern.`,
          { details: { status: current.status } },
        )
      }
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
        'Rechnungen erst beim Export.',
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
        'Erzeugt aus einem Angebot einen Rechnungs-ENTWURF (ohne Nummer – die vergibt export_document) und setzt das Angebot auf „Verrechnet“. ' +
        '`selection` ordnet je Position (Positions-ID) die vom Kunden gewählte Alternative (Alternativ-ID) zu; ' +
        '`null` oder fehlend = ursprüngliche Position. Die Rechnung enthält keine Alternativen. Ein Angebot kann mehrfach verrechnet werden ' +
        '(Teilrechnungen; Positionen danach mit update_document anpassen). `invoicing` zeigt alle Rechnungen des Angebots und den bereits verrechneten Betrag.',
      input: ConvertInputSchema.extend({ id: z.string().min(1).describe('ID des Angebots') }),
      output: ConvertResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await convertOffer(ctx, id, input)
      return {
        data: result,
        text: `Rechnung angelegt: ${documentText(result.invoice)}\nAngebot ${result.offer.number ?? result.offer.id} ist jetzt „${result.offer.statusLabel}“.${invoicingText(result.invoicing)}${checksText(result.checks)}`,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'check_document',
      title: 'Beleg prüfen',
      description:
        'Prüft einen Beleg (Pflichtangaben, Positionen, Gruppenregel, Rabatte, Summen, Nummer, Firmendaten) und liefert die Prüfungen mit ' +
        'Schweregrad info (Hinweis), warning (Warnung) oder error (Fehler). Fehler verhindern den Export, nie das Speichern. ' +
        '`exportable` = false, wenn ein Fehler vorliegt.',
      input: z.object({ id: idField }),
      output: DocumentChecksResultSchema,
      readOnly: true,
    },
    async ({ id }) => {
      const result = await getDocumentChecks(ctx, id)
      const summary = result.checks.length === 0 ? 'Keine Befunde.' : `${result.checks.length} Befunde.`
      return {
        data: result,
        text: `${summary} ${result.exportable ? 'Export möglich.' : 'Export nicht möglich (Fehler).'}${checksText(result.checks)}`,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'export_document',
      title: 'Beleg exportieren (abschließen)',
      description:
        'Schließt einen Beleg ab: vergibt die nächste Nummer aus dem Nummernkreis (falls noch keine gesetzt ist – bei Rechnungen der Normalfall), ' +
        'setzt den Status von DRAFT auf SENT („Beim Kunden“ bzw. „Wartet auf Zahlung“), speichert den Exportzeitpunkt und erzeugt das PDF ' +
        '(eingebettete Ressource, Base64). Prüfungen mit Schweregrad error verhindern den Export (Tool-Fehler mit der Liste). ' +
        'Nur aufrufen, wenn der Benutzer den Beleg wirklich abschließen will – die Rechnungsnummer ist danach vergeben.',
      input: ExportInputSchema.extend({ id: idField }),
      output: DocumentResultSchema.extend({ pdf: PdfInfoSchema }),
    },
    async ({ id, ...input }) => {
      const { pdf, ...result } = await exportDocument(ctx, id, input)
      const out = pdfOutput(id, pdf)
      return {
        data: { ...result, pdf: out.info },
        text: `${resultText('Exportiert: ', result)}\nPDF: ${out.info.filename} (${Math.ceil(out.info.sizeBytes / 1024)} KB).`,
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
    ({ items, vatRate, discountPercent }) => {
      const result = calculateTotalsPreview({ items, vatRate, discountPercent })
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
      name: 'get_document_pdf',
      title: 'PDF eines Belegs',
      description:
        'Erzeugt eine PDF-VORSCHAU des aktuellen Stands (gleiches Layout wie in der App; Entwürfe ohne Nummer). Ändert nichts – ' +
        'zum Abschließen export_document verwenden. Das PDF kommt als eingebettete Ressource (Base64, application/pdf); ' +
        '`downloadPath` ist der REST-Pfad für einen direkten Download mit derselben Anmeldung.',
      input: z.object({ id: idField }),
      output: PdfInfoSchema.extend({ uri: z.string() }),
      readOnly: true,
    },
    async ({ id }) => {
      const out = pdfOutput(id, await renderDocumentPdf(ctx, id))
      return {
        data: { ...out.info, uri: out.uri },
        text: `PDF erstellt: ${out.info.filename} (${Math.ceil(out.info.sizeBytes / 1024)} KB).`,
        extra: out.extra,
      }
    },
  )
}

