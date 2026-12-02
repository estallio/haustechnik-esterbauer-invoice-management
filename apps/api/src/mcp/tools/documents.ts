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
  listDocuments,
  updateDocument,
} from '../../services/documents.ts'
import { renderDocumentPdf } from '../../services/pdf.ts'
import {
  ConvertInputSchema,
  ConvertResultSchema,
  DocumentListFilterSchema,
  DocumentListResultSchema,
  DocumentUpdateInputSchema,
  DocumentWriteResultSchema,
  DuplicateInputSchema,
  OfferCreateInputSchema,
  StoredDocumentSchema,
  TotalsPreviewInputSchema,
  TotalsPreviewSchema,
} from '../../services/schemas.ts'
import type { DocumentCreateInput, DocumentUpdateInput } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'
import { documentLine, documentText, warningsText } from './format.ts'

const idField = z.string().min(1).describe('ID des Belegs (aus search_documents)')

/** Statuses an agent may set; everything else (accepted, paid, cancelled, …) is done by people in the app. */
const AGENT_STATUSES = ['DRAFT', 'SENT'] as const

const ListInput = DocumentListFilterSchema.omit({ includeDeleted: true })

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
        'Beträge sind in Cent. Gelöschte Belege werden nicht gefunden.',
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
        'Lädt einen Beleg vollständig (Kopf, Kunde, Positionen mit IDs, Alternativen, Summen, Version). ' +
        'Die Version wird für update_document benötigt.',
      input: z.object({ id: idField }),
      output: z.object({ document: StoredDocumentSchema }),
      readOnly: true,
    },
    async ({ id }) => {
      const document = await getDocument(ctx, id)
      return { data: { document }, text: documentText(document) }
    },
  )

  defineTool(
    server,
    {
      name: 'create_document',
      title: 'Beleg anlegen (Entwurf)',
      description:
        'Legt einen Angebots- oder Rechnungs-ENTWURF an. Die Nummer vergibt das System automatisch (nächste Nummer des Nummernkreises). ' +
        'Fehlende Felder bekommen die Standardwerte (20 % USt., Standardtexte). Kunde: entweder `customerId` (Kundenstamm, siehe search_customers) ' +
        'oder `customer` (Name, Anschrift, …). Positionen und Gruppen in `items` (Beträge in Cent); ' +
        'bei Gruppen muss das erste Element eine Gruppe sein. Die Antwort enthält Hinweise, z. B. fehlende UID des Empfängers.',
      input: CreateInput,
      output: DocumentWriteResultSchema,
    },
    async (args) => {
      const result = await createDocument(ctx, { ...args, status: 'DRAFT' } as DocumentCreateInput)
      return { data: result, text: `Entwurf angelegt: ${documentText(result.document)}${warningsText(result.warnings)}` }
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
        'sind änderbar. Hinweise (geänderte Nummer, fehlende UID) stehen in `warnings`.',
      input: UpdateInput,
      output: DocumentWriteResultSchema,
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
      return { data: result, text: `Beleg geändert: ${documentText(result.document)}${warningsText(result.warnings)}` }
    },
  )

  defineTool(
    server,
    {
      name: 'duplicate_document',
      title: 'Beleg duplizieren',
      description: 'Kopiert einen Beleg als neuen Entwurf mit neuer Nummer (Datum: heute, sofern nicht angegeben).',
      input: DuplicateInputSchema.extend({ id: idField }),
      output: DocumentWriteResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await duplicateDocument(ctx, id, input)
      return { data: result, text: `Kopie angelegt: ${documentText(result.document)}${warningsText(result.warnings)}` }
    },
  )

  defineTool(
    server,
    {
      name: 'convert_offer_to_invoice',
      title: 'Angebot in Rechnung umwandeln',
      description:
        'Erzeugt aus einem Angebot einen Rechnungs-ENTWURF mit neuer Rechnungsnummer und setzt das Angebot auf „Verrechnet“. ' +
        '`selection` ordnet je Position (Positions-ID) die vom Kunden gewählte Alternative (Alternativ-ID) zu; ' +
        '`null` oder fehlend = ursprüngliche Position. Die Rechnung enthält keine Alternativen. Ein Angebot kann nur einmal verrechnet werden.',
      input: ConvertInputSchema.extend({ id: z.string().min(1).describe('ID des Angebots') }),
      output: ConvertResultSchema,
    },
    async ({ id, ...input }) => {
      const result = await convertOffer(ctx, id, input)
      return {
        data: result,
        text: `Rechnung angelegt: ${documentText(result.invoice)}\nAngebot ${result.offer.number ?? result.offer.id} ist jetzt „${result.offer.statusLabel}“.${warningsText(result.warnings)}`,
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
        'Erzeugt das PDF eines Belegs (gleiches Layout wie in der App). Das PDF kommt als eingebettete Ressource (Base64, application/pdf); ' +
        '`downloadPath` ist der REST-Pfad für einen direkten Download mit derselben Anmeldung.',
      input: z.object({ id: idField }),
      output: z.object({
        filename: z.string(),
        mimeType: z.literal('application/pdf'),
        sizeBytes: z.int(),
        downloadPath: z.string(),
        uri: z.string(),
      }),
      readOnly: true,
    },
    async ({ id }) => {
      const { pdf, filename } = await renderDocumentPdf(ctx, id)
      const uri = `hte://documents/${id}/pdf`
      return {
        data: { filename, mimeType: 'application/pdf' as const, sizeBytes: pdf.length, downloadPath: `/api/documents/${id}/pdf`, uri },
        text: `PDF erstellt: ${filename} (${Math.ceil(pdf.length / 1024)} KB).`,
        extra: [
          { type: 'resource', resource: { uri, mimeType: 'application/pdf', blob: Buffer.from(pdf).toString('base64') } },
        ],
      }
    },
  )
}

