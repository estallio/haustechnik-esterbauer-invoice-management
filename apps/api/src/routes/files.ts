import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import { INLINE_FILE_TYPES, deleteFile, getFileInfo, listFiles, readFileContent, renameFile, uploadFile } from '../services/files.ts'
import type { FileOwner } from '../services/files.ts'
import { FileInfoSchema, FileListSchema, FileRenameInputSchema } from '../services/schemas.ts'
import type { AppEnv } from '../types.ts'
import { IdParamSchema, contentDisposition, errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

const tags = ['files']
const middleware = [requireSession]

const UploadFormSchema = z.object({
  file: z.custom<File>((value) => value instanceof File, 'Feld `file` (Datei) fehlt.').openapi({ type: 'string', format: 'binary' }),
  /** Optional display name (default: the uploaded file's name). */
  filename: z.string().optional(),
})

const uploadBody = {
  required: true,
  content: { 'multipart/form-data': { schema: UploadFormSchema } },
}

const owners = [
  { path: '/api/documents/{id}/files', label: 'Belegs', owner: (id: string): FileOwner => ({ documentId: id }) },
  { path: '/api/customers/{id}/files', label: 'Kunden', owner: (id: string): FileOwner => ({ customerId: id }) },
] as const

const FileIdParamSchema = z.object({
  fileId: z.string().min(1).openapi({ param: { name: 'fileId', in: 'path' } }),
})

const getRoute = createRoute({
  method: 'get',
  path: '/api/files/{fileId}',
  tags,
  security,
  middleware,
  summary: 'Datei: Metadaten',
  request: { params: FileIdParamSchema },
  responses: { 200: jsonContent(FileInfoSchema, 'Datei'), ...errorResponses(404) },
})

const contentRoute = createRoute({
  method: 'get',
  path: '/api/files/{fileId}/content',
  tags,
  security,
  middleware,
  summary: 'Datei herunterladen (PDF und Bilder inline, sonst als Anhang)',
  request: { params: FileIdParamSchema, query: z.object({ download: z.enum(['true', 'false']).optional() }) },
  responses: {
    200: { description: 'Inhalt', content: { 'application/octet-stream': { schema: z.string().openapi({ type: 'string', format: 'binary' }) } } },
    ...errorResponses(404),
  },
})

const renameRoute = createRoute({
  method: 'patch',
  path: '/api/files/{fileId}',
  tags,
  security,
  middleware,
  summary: 'Datei umbenennen (nicht ausgestellte PDFs; nicht Agents)',
  request: { params: FileIdParamSchema, body: jsonBody(FileRenameInputSchema) },
  responses: { 200: jsonContent(FileInfoSchema, 'Umbenannt'), ...errorResponses(404, 422) },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/api/files/{fileId}',
  tags,
  security,
  middleware,
  summary: 'Datei endgültig löschen (ausgestellte PDFs bleiben zur Aufbewahrung; nicht Agents)',
  request: { params: FileIdParamSchema },
  responses: { 200: jsonContent(FileInfoSchema, 'Gelöscht'), ...errorResponses(404) },
})

export function registerFiles(app: OpenAPIHono<AppEnv>) {
  for (const { path, label, owner } of owners) {
    const listRoute = createRoute({
      method: 'get',
      path,
      tags,
      security,
      middleware,
      summary: `Dateien des ${label} (neueste zuerst; inkl. ausgestellter PDFs)`,
      request: { params: IdParamSchema },
      responses: { 200: jsonContent(FileListSchema, 'Dateien'), ...errorResponses(404) },
    })
    const uploadRoute = createRoute({
      method: 'post',
      path,
      tags,
      security,
      middleware,
      summary: `Datei zum ${label} hochladen (multipart/form-data, Feld \`file\`)`,
      description:
        'Erlaubt: PDF, Bilder (JPEG, PNG, WebP, GIF, HEIC), Text/CSV, E-Mail (.eml), ZIP, Word/Excel/OpenDocument. Höchstgröße ' +
        '`FILE_MAX_MB` (Standard 20 MB; Agents `AGENT_FILE_MAX_MB`, Standard 5 MB) – sonst 413 `payload_too_large`.',
      request: { params: IdParamSchema, body: uploadBody },
      responses: { 201: jsonContent(FileInfoSchema, 'Hochgeladen'), ...errorResponses(404, 422) },
    })
    app.openapi(listRoute, async (c) => c.json(await listFiles(serviceContext(c), owner(c.req.valid('param').id)), 200))
    app.openapi(uploadRoute, async (c) => {
      const form = c.req.valid('form')
      const file = form.file
      const info = await uploadFile(serviceContext(c), owner(c.req.valid('param').id), {
        filename: form.filename?.trim() || file.name,
        contentType: file.type,
        data: new Uint8Array(await file.arrayBuffer()),
      })
      return c.json(info, 201)
    })
  }

  app.openapi(getRoute, async (c) => c.json(await getFileInfo(serviceContext(c), c.req.valid('param').fileId), 200))

  app.openapi(contentRoute, async (c) => {
    const { file, content } = await readFileContent(serviceContext(c), c.req.valid('param').fileId)
    const inline = INLINE_FILE_TYPES.has(file.contentType) && c.req.valid('query').download !== 'true'
    return c.body(content, 200, {
      'Content-Type': file.contentType,
      'Content-Length': String(content.length),
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', file.filename),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
  })

  app.openapi(renameRoute, async (c) =>
    c.json(await renameFile(serviceContext(c), c.req.valid('param').fileId, c.req.valid('json')), 200),
  )
  app.openapi(deleteRoute, async (c) => c.json(await deleteFile(serviceContext(c), c.req.valid('param').fileId), 200))
}
