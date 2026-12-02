// Files of documents and customers: upload, list, download, rename, delete. Metadata in the table `files`, content in
// the file storage (`storage.ts`, a Docker volume by default). The frozen PDF of an issue is a file of kind
// `issued_pdf`: read-only (no rename/delete) and kept when its document is deleted (retention, BAO). Uploads go with
// their document/customer.
// Storage and database are kept consistent by ordering: the content is written before the row is inserted (a failed
// insert removes it again), and deleted only after the row is gone (worst case an orphaned blob, never a row without
// content).
import { createHash, randomUUID } from 'node:crypto'
import { and, desc, eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { customers, documents, files } from '../db/schema/index.ts'
import type { FileKind } from '../db/schema/index.ts'
import type { FilesConfig, ServiceContext, Tx } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { forbidAgent, forbidden, isAgent } from './permissions.ts'
import { FileRenameInputSchema, FilenameSchema } from './schemas.ts'
import type { FileInfo, FileRenameInput } from './schemas.ts'

export const DEFAULT_FILE_MAX_BYTES = 20 * 1024 * 1024
export const DEFAULT_AGENT_FILE_MAX_BYTES = 5 * 1024 * 1024

/** Allowed content types with their file extensions (the first one is used when a name has no extension). */
export const ALLOWED_FILE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'application/pdf': ['pdf'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/heic': ['heic'],
  'text/plain': ['txt'],
  'text/csv': ['csv'],
  'message/rfc822': ['eml'],
  'application/zip': ['zip'],
  'application/msword': ['doc'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.oasis.opendocument.text': ['odt'],
  'application/vnd.oasis.opendocument.spreadsheet': ['ods'],
}

/** Content types a browser may show inline (everything else is served as download). */
export const INLINE_FILE_TYPES: ReadonlySet<string> = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'])

/** Request body size that fits a file of `bytes` sent Base64-encoded in JSON (MCP `attach_file`), with some room. */
export const base64RequestBytes = (bytes: number) => Math.ceil((bytes * 4) / 3) + 256 * 1024

export type FileOwner = { documentId: string } | { customerId: string }

type FileRow = typeof files.$inferSelect

export const fileDownloadPath = (id: string) => `/api/files/${id}/content`

export function toFileInfo(row: FileRow): FileInfo {
  return {
    id: row.id,
    kind: row.kind,
    documentId: row.documentId,
    customerId: row.customerId,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    downloadPath: fileDownloadPath(row.id),
  }
}

function filesOf(ctx: Pick<ServiceContext, 'files'>): FilesConfig {
  if (!ctx.files) throw new Error('File storage is not configured (ServiceContext.files).')
  return ctx.files
}

const formatMb = (bytes: number) => `${(bytes / 1024 / 1024).toLocaleString('de-AT', { maximumFractionDigits: 1 })} MB`

/** Largest file for this actor (agents: `agentMaxBytes`). */
export function maxFileBytes(ctx: Pick<ServiceContext, 'files' | 'actor'>): number {
  const config = filesOf(ctx)
  return isAgent(ctx) ? (config.agentMaxBytes ?? DEFAULT_AGENT_FILE_MAX_BYTES) : (config.maxBytes ?? DEFAULT_FILE_MAX_BYTES)
}

/** Safe display name: no path parts or control characters, at most 200 characters. */
export function cleanFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f"]/g, '').trim()
  return parseOrThrow(FilenameSchema, cleaned, 'Dateiname')
}

const extensionOf = (filename: string) => /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase()

/**
 * Content type of an upload: the given type (without parameters) if allowed; missing or `application/octet-stream`
 * → derived from the file extension. Anything else is rejected (422).
 */
export function resolveContentType(filename: string, given: string | undefined): string {
  const type = given?.split(';')[0]?.trim().toLowerCase()
  if (type && type !== 'application/octet-stream') {
    if (ALLOWED_FILE_TYPES[type]) return type
  } else {
    const extension = extensionOf(filename)
    const match = Object.entries(ALLOWED_FILE_TYPES).find(([, extensions]) => extension && extensions.includes(extension))
    if (match) return match[0]
  }
  throw new ServiceError(
    'validation_error',
    `Dateityp nicht erlaubt (${type || extensionOf(filename) || 'unbekannt'}). Erlaubt: PDF, Bilder (JPEG, PNG, WebP, GIF, HEIC), Text/CSV, E-Mail, ZIP, Word/Excel/OpenDocument.`,
    { details: { contentType: type ?? null } },
  )
}

async function assertOwnerExists(db: Tx, owner: FileOwner): Promise<void> {
  if ('documentId' in owner) {
    const [row] = await db.select({ id: documents.id }).from(documents).where(eq(documents.id, owner.documentId))
    if (!row) throw notFound(`Beleg ${owner.documentId} nicht gefunden.`)
  } else {
    const [row] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, owner.customerId))
    if (!row) throw notFound(`Kunde ${owner.customerId} nicht gefunden.`)
  }
}

/** Writes content to the storage under a new key. */
async function writeBlob(ctx: ServiceContext, data: Uint8Array): Promise<{ storageKey: string; sha256: string }> {
  const now = nowOf(ctx)
  const storageKey = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}`
  await filesOf(ctx).storage.put(storageKey, data)
  return { storageKey, sha256: createHash('sha256').update(data).digest('hex') }
}

/** Deletes contents after their rows are gone (best effort: a leftover blob is harmless). */
export async function removeBlobs(ctx: Pick<ServiceContext, 'files'>, keys: readonly string[]): Promise<void> {
  if (keys.length === 0 || !ctx.files) return
  const results = await Promise.allSettled(keys.map((key) => ctx.files!.storage.delete(key)))
  for (const result of results) if (result.status === 'rejected') console.error('Deleting file content failed', result.reason)
}

export interface NewFile {
  kind: FileKind
  owner: FileOwner
  filename: string
  contentType: string
  data: Uint8Array
}

/**
 * Stores a file: content first, then the row inside `tx` (the caller's transaction, e.g. issuing). If the insert fails
 * the content is removed again; if the caller's transaction fails later, the content stays as a harmless orphan.
 */
export async function storeFile(ctx: ServiceContext, tx: Tx, file: NewFile): Promise<FileInfo> {
  const { storageKey, sha256 } = await writeBlob(ctx, file.data)
  try {
    const now = nowOf(ctx)
    const [row] = await tx
      .insert(files)
      .values({
        id: randomUUID(),
        kind: file.kind,
        documentId: 'documentId' in file.owner ? file.owner.documentId : null,
        customerId: 'customerId' in file.owner ? file.owner.customerId : null,
        filename: file.filename,
        contentType: file.contentType,
        sizeBytes: file.data.length,
        sha256,
        storageKey,
        createdBy: ctx.userId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    return toFileInfo(row!)
  } catch (error) {
    await removeBlobs(ctx, [storageKey])
    throw error
  }
}

export interface UploadInput {
  filename: string
  /** MIME type as sent by the client; derived from the extension if missing/generic. */
  contentType?: string
  data: Uint8Array
}

/** Uploads a file to a document or customer (also agents; size limit per actor). */
export async function uploadFile(ctx: ServiceContext, owner: FileOwner, input: UploadInput): Promise<FileInfo> {
  const filename = cleanFilename(input.filename)
  const contentType = resolveContentType(filename, input.contentType)
  const limit = maxFileBytes(ctx)
  if (input.data.length === 0) throw new ServiceError('validation_error', 'Die Datei ist leer.')
  if (input.data.length > limit) {
    throw new ServiceError('payload_too_large', `Die Datei ist zu groß (${formatMb(input.data.length)}, höchstens ${formatMb(limit)}).`, {
      details: { sizeBytes: input.data.length, maxBytes: limit },
    })
  }
  return ctx.db.transaction(async (tx) => {
    await assertOwnerExists(tx, owner)
    return storeFile(ctx, tx, { kind: 'upload', owner, filename, contentType, data: input.data })
  })
}

/** Files of an existing document or customer, newest first (issued PDFs included). */
export async function listFiles(ctx: Pick<ServiceContext, 'db'>, owner: FileOwner): Promise<{ items: FileInfo[] }> {
  await assertOwnerExists(ctx.db, owner)
  const where = 'documentId' in owner ? eq(files.documentId, owner.documentId) : eq(files.customerId, owner.customerId)
  const rows = await ctx.db.select().from(files).where(where).orderBy(desc(files.createdAt), desc(files.id))
  return { items: rows.map(toFileInfo) }
}

async function findFileRow(db: Db, id: string): Promise<FileRow> {
  const [row] = await db.select().from(files).where(eq(files.id, id))
  if (!row) throw notFound(`Datei ${id} nicht gefunden.`)
  return row
}

/**
 * Metadata of a file. Also works for issued PDFs of deleted documents (retention) – they just don't show up in any
 * listing because their document is gone.
 */
export async function getFileInfo(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<FileInfo> {
  return toFileInfo(await findFileRow(ctx.db, id))
}

/** Metadata and content of a file. */
export async function readFileContent(ctx: Pick<ServiceContext, 'db' | 'files'>, id: string): Promise<{ file: FileInfo; content: Uint8Array<ArrayBuffer> }> {
  const row = await findFileRow(ctx.db, id)
  return { file: toFileInfo(row), content: await filesOf(ctx).storage.get(row.storageKey) }
}

function assertChangeable(row: FileRow): void {
  if (row.kind === 'issued_pdf') {
    throw forbidden('Ausgestellte PDFs werden unverändert aufbewahrt (BAO) und können nicht umbenannt oder gelöscht werden.', {
      fileId: row.id,
    })
  }
}

/** Renames an upload (not issued PDFs; not agents). */
export async function renameFile(ctx: ServiceContext, id: string, input: FileRenameInput): Promise<FileInfo> {
  forbidAgent(ctx, 'Dateien umbenennen')
  const filename = cleanFilename(parseOrThrow(FileRenameInputSchema, input, 'Datei').filename)
  const row = await findFileRow(ctx.db, id)
  assertChangeable(row)
  const [updated] = await ctx.db.update(files).set({ filename, updatedAt: nowOf(ctx) }).where(eq(files.id, id)).returning()
  return toFileInfo(updated!)
}

/** Deletes an upload permanently (not issued PDFs; not agents). Returns its last metadata. */
export async function deleteFile(ctx: ServiceContext, id: string): Promise<FileInfo> {
  forbidAgent(ctx, 'Dateien löschen')
  const row = await findFileRow(ctx.db, id)
  assertChangeable(row)
  await ctx.db.delete(files).where(and(eq(files.id, id), eq(files.kind, 'upload')))
  await removeBlobs(ctx, [row.storageKey])
  return toFileInfo(row)
}

/** Deletes the uploads of a document (inside the deleting transaction); returns the storage keys to remove afterwards. */
export async function deleteDocumentUploads(tx: Tx, documentId: string): Promise<string[]> {
  const rows = await tx
    .delete(files)
    .where(and(eq(files.documentId, documentId), eq(files.kind, 'upload')))
    .returning({ storageKey: files.storageKey })
  return rows.map((row) => row.storageKey)
}

/** Storage keys of a customer's files (rows are removed by the foreign key cascade). */
export async function customerFileKeys(tx: Tx, customerId: string): Promise<string[]> {
  const rows = await tx.select({ storageKey: files.storageKey }).from(files).where(eq(files.customerId, customerId))
  return rows.map((row) => row.storageKey)
}

/** The latest issued PDF of a document, or `null`. */
export async function latestIssuedPdf(db: Tx, documentId: string): Promise<FileRow | null> {
  const [row] = await db
    .select()
    .from(files)
    .where(and(eq(files.documentId, documentId), eq(files.kind, 'issued_pdf')))
    .orderBy(desc(files.createdAt), desc(files.id))
    .limit(1)
  return row ?? null
}
