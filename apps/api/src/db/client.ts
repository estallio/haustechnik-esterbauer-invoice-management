import { mkdirSync } from 'node:fs'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import postgres from 'postgres'
import { migrationsFolder, runMigrations } from './migrate.ts'
import * as schema from './schema/index.ts'

/** Driver-agnostic Drizzle database type (postgres.js in production, PGlite in tests and local dev mode). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export function createDb(databaseUrl: string) {
  const sql = postgres(databaseUrl, { max: 10 })
  const db = drizzle(sql, { schema })
  return { db, sql, close: () => sql.end({ timeout: 5 }) }
}

/** Prefix of the local development database: `pglite:<dir>` (on disk) or `pglite:` (in memory). */
export const PGLITE_PREFIX = 'pglite:'

export const isPgliteUrl = (url: string) => url.startsWith(PGLITE_PREFIX)

/**
 * Opens the database of `DATABASE_URL` and applies pending migrations (unless `migrate: false`).
 *
 * - `postgres://…`: PostgreSQL (production, Docker).
 * - `pglite:<dir>`: **development only** – an embedded PGlite database in `<dir>` (no Docker needed; same migrations
 *   as PostgreSQL, including the `pg_trgm` trigram index). One process at a time: stop the API before running `seed:dev`.
 */
export async function openDatabase(databaseUrl: string, options: { migrate?: boolean } = {}): Promise<{ db: Db; close: () => Promise<void> }> {
  const migrate = options.migrate ?? true
  if (!isPgliteUrl(databaseUrl)) {
    if (migrate) await runMigrations(databaseUrl)
    const { db, close } = createDb(databaseUrl)
    return { db, close }
  }
  // Loaded lazily: PGlite is a dev dependency and never needed with PostgreSQL.
  const [{ PGlite }, { pg_trgm }, { drizzle: drizzlePglite }, { migrate: migratePglite }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('@electric-sql/pglite/contrib/pg_trgm'),
    import('drizzle-orm/pglite'),
    import('drizzle-orm/pglite/migrator'),
  ])
  const dataDir = databaseUrl.slice(PGLITE_PREFIX.length).trim()
  if (dataDir) mkdirSync(dataDir, { recursive: true })
  // pg_trgm must be loaded before the first migration: 0008 creates the extension and the catalog trigram index once.
  const pgliteOptions = { extensions: { pg_trgm } }
  const client = dataDir ? new PGlite(dataDir, pgliteOptions) : new PGlite(pgliteOptions)
  const pgDb = drizzlePglite(client, { schema })
  if (migrate) await migratePglite(pgDb, { migrationsFolder })
  return { db: pgDb as unknown as Db, close: () => client.close() }
}

export { schema }
