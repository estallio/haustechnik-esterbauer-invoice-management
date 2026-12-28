// Automatic fetch of supplier files (docs/lieferanten-integration.md §5.3): ask the supplier's adapter which files it
// offers, download only versions not taken yet (ETag / Last-Modified + size), import them like an upload and log the
// run. Runs daily for suppliers with `autoFetch`, or by hand from the settings.
import { isoDateInTimeZone, randomId } from '@hte/shared'
import { and, desc, eq, lt } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { catalogImports, supplierFetchRuns, supplierFetchedFiles, suppliers } from '../db/schema/index.ts'
import { OutdatedCatalogError, failInterruptedImports, startCatalogImport } from './catalog.ts'
import type { SupplierFetchRun } from './catalogSchemas.ts'
import { SYSTEM_ACTOR, nowOf } from './context.ts'
import type { ServiceContext } from './context.ts'
import { ServiceError, isUniqueViolation, notFound } from './errors.ts'
import { requireAdmin } from './permissions.ts'
import { supplierCredentials } from './supplierAccounts.ts'
import { sourceAdapter } from './supplierSources.ts'
import { checkMailbox, mailboxDue } from './datanormMailbox.ts'
import type { MailboxConnector } from './datanormMailbox.ts'
import type { RemoteFile, SourceAdapter } from './supplierSources.ts'
import { storable } from './text.ts'

type RunRow = typeof supplierFetchRuns.$inferSelect

export interface FetchOptions {
  trigger: 'schedule' | 'manual' | 'mail'
  /** Injectable for tests. Default: global `fetch`. */
  fetch?: typeof fetch
  /** Largest file in bytes (default 2 GB – Holter's article file has 165 MB). */
  maxBytes?: number
}

const DOWNLOAD_TIMEOUT_MS = 20 * 60_000
/** A run older than this that never finished counts as cut off (server restart). */
const STALE_RUN_MS = 3 * 60 * 60_000
/** Daily runs per supplier and day at most, when restarts keep cutting them off (the fetch itself may be the reason). */
const MAX_DAILY_ATTEMPTS = 3

export function toFetchRun(row: RunRow): SupplierFetchRun {
  return {
    id: row.id,
    supplierId: row.supplierId,
    source: row.source,
    trigger: row.trigger,
    status: row.status,
    message: row.message,
    files: row.files,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  }
}

export async function listFetchRuns(ctx: ServiceContext, supplierId: string, limit = 10): Promise<{ items: SupplierFetchRun[] }> {
  const rows = await ctx.db
    .select()
    .from(supplierFetchRuns)
    .where(eq(supplierFetchRuns.supplierId, supplierId))
    .orderBy(desc(supplierFetchRuns.startedAt))
    .limit(limit)
  return { items: rows.map(toFetchRun) }
}

/** At server start: imports and fetches still marked as running were cut off by the restart. */
export async function failInterrupted(ctx: ServiceContext): Promise<void> {
  await failInterruptedImports(ctx)
  await ctx.db
    .update(supplierFetchRuns)
    .set({ status: 'failed', finishedAt: nowOf(ctx), message: 'Abgebrochen (Server neu gestartet).', interrupted: true })
    .where(eq(supplierFetchRuns.status, 'running'))
}

/**
 * Starts a fetch for one supplier. Answers at once with the running entry unless `wait` is set; the outcome is stored
 * in the run (and the import log).
 */
export async function startSupplierFetch(
  ctx: ServiceContext,
  supplierId: string,
  options: FetchOptions,
  { wait = false }: { wait?: boolean } = {},
): Promise<SupplierFetchRun> {
  if (options.trigger === 'manual') requireAdmin(ctx, 'Lieferantendaten abrufen')
  const [supplier] = await ctx.db.select().from(suppliers).where(eq(suppliers.id, supplierId))
  if (!supplier) throw notFound('Lieferant nicht gefunden.')
  const adapter = sourceAdapter(supplier.source)
  if (!adapter) throw new ServiceError('validation_error', `Für ${supplier.name} ist keine Abruf-Quelle eingestellt.`)
  const now = nowOf(ctx)
  await ctx.db
    .update(supplierFetchRuns)
    .set({ status: 'failed', finishedAt: now, message: 'Abgebrochen (Server neu gestartet?).', interrupted: true })
    .where(
      and(
        eq(supplierFetchRuns.status, 'running'),
        eq(supplierFetchRuns.supplierId, supplierId),
        lt(supplierFetchRuns.startedAt, new Date(now.getTime() - STALE_RUN_MS)),
      ),
    )
  const running = await ctx.db
    .select({ id: supplierFetchRuns.id })
    .from(supplierFetchRuns)
    .where(and(eq(supplierFetchRuns.supplierId, supplierId), eq(supplierFetchRuns.status, 'running')))
  const conflict = () => new ServiceError('conflict', `Für ${supplier.name} läuft bereits ein Abruf.`)
  if (running.length) throw conflict()
  // Two at the same moment both get here: the unique index lets only one in.
  const [row] = await ctx.db
    .insert(supplierFetchRuns)
    .values({ id: randomId(), supplierId, source: adapter.id, trigger: options.trigger, startedAt: now })
    .returning()
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? conflict() : error
    })
  // The imports run as the system (the person only started the fetch).
  const system: ServiceContext = { ...ctx, actor: SYSTEM_ACTOR }
  const job = runFetch(system, row!, adapter, options)
  if (wait) return job
  job.catch(() => {})
  return toFetchRun(row!)
}

async function runFetch(ctx: ServiceContext, run: RunRow, adapter: SourceAdapter, options: FetchOptions): Promise<SupplierFetchRun> {
  const fetcher = options.fetch ?? fetch
  const files: RunRow['files'] = []
  const finish = async (status: 'done' | 'failed', message: string) => {
    const [row] = await ctx.db
      .update(supplierFetchRuns)
      .set({ status, message: storable(message), files, finishedAt: nowOf(ctx) })
      .where(eq(supplierFetchRuns.id, run.id))
      .returning()
    return toFetchRun(row!)
  }
  try {
    const credentials = adapter.needsLogin ? await supplierCredentials(ctx, run.supplierId) : null
    if (adapter.needsLogin && !credentials) return await finish('failed', 'Kein Portal-Zugang hinterlegt.')
    const offered = await adapter.listFiles({ fetch: fetcher, now: nowOf(ctx), credentials })
    const taken = await ctx.db
      .select({ key: supplierFetchedFiles.fileKey, version: supplierFetchedFiles.version })
      .from(supplierFetchedFiles)
      .where(eq(supplierFetchedFiles.supplierId, run.supplierId))
    const seen = new Set(taken.map((t) => seenKey(t, t.version)))
    const hasCatalog = await hasArticleFile(ctx, run.supplierId)
    let initialTaken = false
    let skipped = 0
    let failure: string | null = null

    for (const file of offered) {
      if (file.initial && hasCatalog) continue
      try {
        let version = file.version ?? null
        if (!version) {
          const head = await fetcher(file.url, { method: 'HEAD', signal: AbortSignal.timeout(60_000) })
          if (!head.ok) throw new Error(`Server antwortet mit ${head.status}.`)
          version = versionOf(head)
        }
        if (version && seen.has(seenKey(file, version))) continue
        if (initialTaken && !file.initial) {
          // Same run as a full file: its state is contained there; remember it so it is not imported later.
          await remember(ctx, run.supplierId, file, version ?? 'ohne-version', null, null, 'im Artikelstamm enthalten')
          files.push({ name: file.name, importId: null, note: 'im Artikelstamm enthalten' })
          continue
        }
        const { chunks, sha256 } = await download(fetcher, file, options.maxBytes ?? 2 * 1024 ** 3)
        const finalVersion = version ?? `sha256:${sha256}`
        if (seen.has(seenKey(file, finalVersion))) continue
        if (file.mode === 'full') {
          // Forgotten before the import, so they also come back when this run is cut off in between.
          for (const other of offered.filter((o) => o.supplement)) {
            await forget(ctx, run.supplierId, other)
            for (const key of seen) if (key.startsWith(seenKey(other, ''))) seen.delete(key)
          }
        }
        const imported = await startCatalogImport(
          ctx,
          { supplierId: run.supplierId, fileName: file.name, data: iterate(chunks), mode: file.mode, skipOutdated: !file.supplement },
          { wait: true },
        ).catch((error: unknown) => {
          if (error instanceof OutdatedCatalogError) return error
          throw error
        })
        if (imported instanceof OutdatedCatalogError) {
          const note = `übersprungen: ${imported.message}`
          await remember(ctx, run.supplierId, file, finalVersion, sha256, null, note)
          files.push({ name: file.name, importId: null, note })
          skipped++
          continue
        }
        if (imported.status !== 'done') {
          files.push({ name: file.name, importId: imported.id, note: 'fehlgeschlagen' })
          throw new Error(imported.errors[0] ?? 'Import fehlgeschlagen.')
        }
        await remember(ctx, run.supplierId, file, finalVersion, sha256, imported.id, null)
        seen.add(seenKey(file, finalVersion))
        files.push({ name: file.name, importId: imported.id })
        if (file.initial) initialTaken = true
      } catch (error) {
        // The files build on each other: the later ones wait until this one is in.
        failure = `${file.name}: ${error instanceof Error ? error.message : String(error)}`
        break
      }
    }

    const imported = files.filter((f) => f.importId && !f.note).length
    const parts = [
      imported ? `${imported} ${imported === 1 ? 'Datei' : 'Dateien'} eingelesen` : failure ? null : 'nichts Neues',
      skipped ? `${skipped} ${skipped === 1 ? 'Datei' : 'Dateien'} übersprungen (älter als der Katalog)` : null,
      failure,
    ]
    return await finish(failure ? 'failed' : 'done', parts.filter(Boolean).join(' · '))
  } catch (error) {
    return finish('failed', error instanceof Error ? error.message : String(error))
  }
}

const seenKey = (file: { key: string }, version: string) => `${file.key}\n${version}`

async function hasArticleFile(ctx: ServiceContext, supplierId: string): Promise<boolean> {
  const rows = await ctx.db
    .select({ stats: catalogImports.stats, mode: catalogImports.mode })
    .from(catalogImports)
    .where(and(eq(catalogImports.supplierId, supplierId), eq(catalogImports.status, 'done'), eq(catalogImports.mode, 'full')))
  return rows.some((r) => (r.stats?.articles ?? 0) > 0)
}

/** Version of a file from the server's headers; `null` when it sends none (then the content hash decides). */
function versionOf(res: Response): string | null {
  const etag = res.headers.get('etag')
  if (etag) return `etag:${etag}`
  const modified = res.headers.get('last-modified')
  const length = res.headers.get('content-length')
  return modified ? `modified:${modified}|${length ?? ''}` : null
}

async function download(fetcher: typeof fetch, file: RemoteFile, maxBytes: number): Promise<{ chunks: Uint8Array[]; sha256: string }> {
  const res = await fetcher(file.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status}).`)
  const length = Number(res.headers.get('content-length') ?? 0)
  if (length > maxBytes) throw new Error(`Datei ist zu groß (${Math.round(length / 1024 ** 2)} MB).`)
  const hash = createHash('sha256')
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > maxBytes) throw new Error('Datei ist zu groß.')
    hash.update(chunk)
    chunks.push(chunk)
  }
  return { chunks, sha256: hash.digest('hex') }
}

/** The downloaded pieces for the import – not joined, so a large file is in memory only once. */
async function* iterate(chunks: Uint8Array[]): AsyncIterable<Uint8Array> {
  yield* chunks
}

async function forget(ctx: ServiceContext, supplierId: string, file: RemoteFile) {
  await ctx.db
    .delete(supplierFetchedFiles)
    .where(and(eq(supplierFetchedFiles.supplierId, supplierId), eq(supplierFetchedFiles.fileKey, file.key)))
}

async function remember(
  ctx: ServiceContext,
  supplierId: string,
  file: RemoteFile,
  version: string,
  sha256: string | null,
  importId: string | null,
  note: string | null,
) {
  await ctx.db
    .insert(supplierFetchedFiles)
    .values({ supplierId, fileKey: file.key, version, sha256, importId, note, fetchedAt: nowOf(ctx) })
    .onConflictDoNothing()
}

// ---------- Daily schedule ----------

export interface FetchSchedule {
  stop(): void
  /** One check now (also used by tests): fetches every due supplier, one after the other. */
  tick(): Promise<void>
}

/**
 * Daily fetch of all suppliers with `autoFetch`: from `hour` o'clock (Vienna time) on, once per day and supplier.
 * Checks every 15 minutes, so a server that was down at that hour catches up.
 */
export function startFetchSchedule(
  ctx: ServiceContext,
  {
    hour = 5,
    intervalMs = 15 * 60_000,
    mailEveryMs = 60 * 60_000,
    fetch: fetcher,
    connect,
  }: { hour?: number; intervalMs?: number; mailEveryMs?: number; fetch?: typeof fetch; connect?: MailboxConnector } = {},
): FetchSchedule {
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      // The mailbox around the clock (cheap; notices start fetches right away) …
      if (await mailboxDue(ctx, mailEveryMs)) {
        const state = await checkMailbox(ctx, {
          trigger: 'schedule',
          ...(connect ? { connect } : {}),
          ...(fetcher ? { fetch: fetcher } : {}),
        }).catch((error: Error) => error)
        console.log(`[mailbox] ${state instanceof Error ? state.message : state.lastCheckMessage}`)
      }
      // … the suppliers' sources once a day from `hour` on.
      const now = nowOf(ctx)
      if (viennaHour(now) < hour) return
      const today = isoDateInTimeZone(now, 'Europe/Vienna')
      const due = await ctx.db.select().from(suppliers).where(eq(suppliers.autoFetch, true))
      for (const supplier of due) {
        if (!sourceAdapter(supplier.source)) continue
        const latest = await ctx.db
          .select({ startedAt: supplierFetchRuns.startedAt, interrupted: supplierFetchRuns.interrupted })
          .from(supplierFetchRuns)
          .where(and(eq(supplierFetchRuns.supplierId, supplier.id), eq(supplierFetchRuns.trigger, 'schedule')))
          .orderBy(desc(supplierFetchRuns.startedAt))
          .limit(MAX_DAILY_ATTEMPTS)
        // Once a day; a run cut off by a restart is tried again.
        const runsToday = latest.filter((r) => isoDateInTimeZone(r.startedAt, 'Europe/Vienna') === today)
        if (runsToday[0] && (!runsToday[0].interrupted || runsToday.length >= MAX_DAILY_ATTEMPTS)) continue
        const run = await startSupplierFetch(
          ctx,
          supplier.id,
          { trigger: 'schedule', ...(fetcher ? { fetch: fetcher } : {}) },
          { wait: true },
        ).catch((error: Error) => error)
        if (run instanceof Error) console.error(`[fetch] ${supplier.name}: ${run.message}`)
        else console.log(`[fetch] ${supplier.name}: ${run.message}`)
      }
    } catch (error) {
      console.error('[fetch] daily run failed', error)
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => void tick(), intervalMs)
  timer.unref()
  setTimeout(() => void tick(), 60_000).unref()
  return { stop: () => clearInterval(timer), tick }
}

function viennaHour(date: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Vienna' }).format(date))
}
