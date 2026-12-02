// File tools: list, read and attach files of documents and customers. Agents may attach (Base64, size limit
// `AGENT_FILE_MAX_MB`) but not rename or delete; issued PDFs are files of kind `issued_pdf`.
import { z } from 'zod'
import { ServiceError } from '../../services/errors.ts'
import { getFileInfo, listFiles, maxFileBytes, readFileContent, uploadFile } from '../../services/files.ts'
import type { FileOwner } from '../../services/files.ts'
import { FileInfoSchema, FileListSchema } from '../../services/schemas.ts'
import type { FileInfo } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'

const OwnerInput = z.object({
  documentId: z.string().min(1).optional().describe('ID des Belegs'),
  customerId: z.string().min(1).optional().describe('ID des Kunden'),
})

function ownerOf(input: z.output<typeof OwnerInput>): FileOwner {
  if (Boolean(input.documentId) === Boolean(input.customerId)) {
    throw new ServiceError('validation_error', 'Bitte genau eines angeben: `documentId` oder `customerId`.')
  }
  return input.documentId ? { documentId: input.documentId } : { customerId: input.customerId! }
}

const fileLine = (file: FileInfo) =>
  `${file.filename} · ${file.contentType} · ${Math.ceil(file.sizeBytes / 1024)} KB${file.kind === 'issued_pdf' ? ' · ausgestelltes PDF' : ''} · ${file.createdAt.slice(0, 10)} [id: ${file.id}]`

/** Decoded size of Base64 text (without decoding). */
const decodedSize = (base64: string) => Math.floor((base64.replace(/[^A-Za-z0-9+/]/g, '').length * 3) / 4)

export const fileTools: ToolModule = (server, ctx) => {
  defineTool(
    server,
    {
      name: 'list_files',
      title: 'Dateien auflisten',
      description:
        'Listet die Dateien eines Belegs (`documentId`) oder eines Kunden (`customerId`), neueste zuerst – inkl. der beim Ausstellen ' +
        'fixierten PDFs (`kind: issued_pdf`).',
      input: OwnerInput,
      output: FileListSchema,
      readOnly: true,
    },
    async (args) => {
      const result = await listFiles(ctx, ownerOf(args))
      return {
        data: result,
        text: result.items.length ? `${result.items.length} Dateien:\n${result.items.map((file) => `- ${fileLine(file)}`).join('\n')}` : 'Keine Dateien.',
      }
    },
  )

  defineTool(
    server,
    {
      name: 'get_file',
      title: 'Datei laden',
      description:
        'Lädt eine Datei (Metadaten und Inhalt als eingebettete Ressource, Base64). `metadataOnly: true` liefert nur die Metadaten. ' +
        '`downloadPath` ist der REST-Pfad für einen direkten Download mit derselben Anmeldung.',
      input: z.object({
        fileId: z.string().min(1).describe('ID der Datei (aus list_files)'),
        metadataOnly: z.boolean().default(false),
      }),
      output: z.object({ file: FileInfoSchema }),
      readOnly: true,
    },
    async ({ fileId, metadataOnly }) => {
      if (metadataOnly) {
        const file = await getFileInfo(ctx, fileId)
        return { data: { file }, text: fileLine(file) }
      }
      const { file, content } = await readFileContent(ctx, fileId)
      return {
        data: { file },
        text: fileLine(file),
        extra: [
          { type: 'resource', resource: { uri: `hte://files/${file.id}`, mimeType: file.contentType, blob: Buffer.from(content).toString('base64') } },
        ],
      }
    },
  )

  defineTool(
    server,
    {
      name: 'attach_file',
      title: 'Datei anhängen',
      description:
        'Hängt eine Datei an einen Beleg (`documentId`) oder Kunden (`customerId`) an. Inhalt als Base64 (`base64`, auch als data:-URL). ' +
        'Erlaubt: PDF, Bilder (JPEG, PNG, WebP, GIF, HEIC), Text/CSV, E-Mail (.eml), ZIP, Word/Excel/OpenDocument; Größe für Agents ' +
        'begrenzt (Standard 5 MB). `contentType` wird sonst aus der Dateiendung bestimmt. Umbenennen/Löschen nur in der App.',
      input: OwnerInput.extend({
        filename: z.string().min(1).describe('Dateiname mit Endung, z. B. „Aufmaß.pdf“'),
        contentType: z.string().optional().describe('MIME-Typ, z. B. application/pdf'),
        base64: z.string().min(1).describe('Inhalt, Base64-kodiert'),
      }),
      output: z.object({ file: FileInfoSchema }),
    },
    async ({ filename, contentType, base64, ...owner }) => {
      const target = ownerOf(owner)
      const dataUrl = /^data:([^;,]+)?(;base64)?,/.exec(base64)
      const payload = dataUrl ? base64.slice(dataUrl[0].length) : base64
      const limit = maxFileBytes(ctx)
      if (decodedSize(payload) > limit) {
        throw new ServiceError('payload_too_large', `Die Datei ist zu groß (höchstens ${Math.floor(limit / 1024 / 1024)} MB für Agents).`, {
          details: { maxBytes: limit },
        })
      }
      if (!/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(payload)) throw new ServiceError('validation_error', '`base64` ist kein gültiges Base64.')
      const file = await uploadFile(ctx, target, {
        filename,
        ...(contentType ?? dataUrl?.[1] ? { contentType: contentType ?? dataUrl?.[1] } : {}),
        data: new Uint8Array(Buffer.from(payload, 'base64')),
      })
      return { data: { file }, text: `Datei angehängt: ${fileLine(file)}` }
    },
  )
}
