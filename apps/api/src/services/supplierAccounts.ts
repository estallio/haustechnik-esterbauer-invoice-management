// Portal logins of the installer at the suppliers (Einstellungen → Lieferanten). Used by the download adapters and
// later the live search. Only admins may see or change them (never agents); the password is stored encrypted and is
// only decrypted for the server's own fetches (`supplierCredentials`), never returned by the API.
import { eq } from 'drizzle-orm'
import { supplierAccounts, suppliers } from '../db/schema/index.ts'
import { LoginTestInputSchema, SupplierAccountInputSchema } from './catalogSchemas.ts'
import type { LoginTestInput, LoginTestResult, SupplierAccount, SupplierAccountInput, SupplierSourceInfo } from './catalogSchemas.ts'
import { nowOf } from './context.ts'
import type { ServiceContext } from './context.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { requireAdmin } from './permissions.ts'
import { SOURCE_ADAPTERS, sourceAdapter } from './supplierSources.ts'

type AccountRow = typeof supplierAccounts.$inferSelect

const toAccount = (row: AccountRow): SupplierAccount => ({
  supplierId: row.supplierId,
  loginUrl: row.loginUrl,
  username: row.username,
  hasPassword: row.passwordEncrypted !== '',
  updatedAt: row.updatedAt.toISOString(),
})

async function requireSupplier(ctx: ServiceContext, supplierId: string) {
  const [row] = await ctx.db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, supplierId))
  if (!row) throw notFound('Lieferant nicht gefunden.')
}

function secretsOf(ctx: ServiceContext) {
  if (!ctx.secrets) throw new ServiceError('conflict', 'Zugangsdaten können auf diesem Server nicht gespeichert werden (kein Schlüssel).')
  return ctx.secrets
}

/** Stored login without the password; `null` when none is stored. */
export async function getSupplierAccount(ctx: ServiceContext, supplierId: string): Promise<SupplierAccount | null> {
  requireAdmin(ctx, 'Zugangsdaten ansehen')
  await requireSupplier(ctx, supplierId)
  const [row] = await ctx.db.select().from(supplierAccounts).where(eq(supplierAccounts.supplierId, supplierId))
  return row ? toAccount(row) : null
}

/** Saves the login; without `password` the stored one stays (a new login needs one). */
export async function setSupplierAccount(ctx: ServiceContext, supplierId: string, input: SupplierAccountInput): Promise<SupplierAccount> {
  requireAdmin(ctx, 'Zugangsdaten ändern')
  const data = parseOrThrow(SupplierAccountInputSchema, input, 'Zugangsdaten')
  await requireSupplier(ctx, supplierId)
  const secrets = secretsOf(ctx)
  const now = nowOf(ctx)
  const [existing] = await ctx.db.select().from(supplierAccounts).where(eq(supplierAccounts.supplierId, supplierId))
  if (!existing && data.password === undefined) throw new ServiceError('validation_error', 'Das Passwort fehlt.')
  const values = {
    loginUrl: data.loginUrl ?? existing?.loginUrl ?? '',
    username: data.username,
    passwordEncrypted: data.password !== undefined ? secrets.encrypt(data.password) : existing!.passwordEncrypted,
    updatedBy: ctx.userId,
    updatedAt: now,
  }
  const [row] = await ctx.db
    .insert(supplierAccounts)
    .values({ supplierId, ...values })
    .onConflictDoUpdate({ target: supplierAccounts.supplierId, set: values })
    .returning()
  return toAccount(row!)
}

export async function deleteSupplierAccount(ctx: ServiceContext, supplierId: string): Promise<{ deleted: boolean }> {
  requireAdmin(ctx, 'Zugangsdaten löschen')
  await requireSupplier(ctx, supplierId)
  const rows = await ctx.db.delete(supplierAccounts).where(eq(supplierAccounts.supplierId, supplierId)).returning()
  return { deleted: rows.length > 0 }
}

/**
 * Decrypted login for the server's own fetches (download adapters, live search) – never pass this to an API response,
 * a log or an agent. `null` when none is stored.
 */
export async function supplierCredentials(
  ctx: ServiceContext,
  supplierId: string,
): Promise<{ loginUrl: string; username: string; password: string } | null> {
  const [row] = await ctx.db.select().from(supplierAccounts).where(eq(supplierAccounts.supplierId, supplierId))
  if (!row) return null
  let password: string
  try {
    password = secretsOf(ctx).decrypt(row.passwordEncrypted)
  } catch {
    throw new ServiceError(
      'conflict',
      'Die gespeicherten Zugangsdaten lassen sich nicht entschlüsseln (Schlüssel geändert?) – bitte neu eingeben.',
    )
  }
  return { loginUrl: row.loginUrl, username: row.username, password }
}

/** Adapters a supplier can use, for the settings (which source, does it need a login, can the login be tested). */
export function listSupplierSources(): { items: SupplierSourceInfo[] } {
  return {
    items: SOURCE_ADAPTERS.map((a) => ({
      id: a.id,
      label: a.label,
      description: a.description,
      needsLogin: a.needsLogin,
      canTestLogin: a.testLogin !== undefined,
    })),
  }
}

/**
 * Tries to sign in at the supplier's portal – with the values of the form (not saved yet) or, where left out, the
 * stored ones. Nothing is saved; the answer never contains the password.
 */
export async function testSupplierLogin(
  ctx: ServiceContext,
  supplierId: string,
  input: LoginTestInput,
  options: { fetch?: typeof fetch } = {},
): Promise<LoginTestResult> {
  requireAdmin(ctx, 'Zugangsdaten testen')
  const data = parseOrThrow(LoginTestInputSchema, input, 'Zugangsdaten')
  const [supplier] = await ctx.db.select().from(suppliers).where(eq(suppliers.id, supplierId))
  if (!supplier) throw notFound('Lieferant nicht gefunden.')
  const adapter = sourceAdapter(supplier.source)
  if (!adapter?.testLogin) {
    return {
      result: 'unsupported',
      message: adapter
        ? `Die Quelle „${adapter.label}“ braucht keinen Login – es gibt nichts zu testen.`
        : `Für ${supplier.name} gibt es noch keinen Portal-Adapter. Der Test kommt mit dem Adapter (GC, Weinmann & Schanz, Buderus, Heinze).`,
    }
  }
  const stored = await supplierCredentials(ctx, supplierId)
  const credentials = {
    loginUrl: data.loginUrl || stored?.loginUrl || '',
    username: data.username || stored?.username || '',
    password: data.password || stored?.password || '',
  }
  if (!credentials.username || !credentials.password) return { result: 'failed', message: 'Benutzername oder Passwort fehlt.' }
  try {
    const message = await adapter.testLogin({ fetch: options.fetch ?? fetch, now: nowOf(ctx), credentials })
    return { result: 'ok', message }
  } catch (error) {
    // The adapter's reason only – never echo what was sent.
    return { result: 'failed', message: error instanceof Error ? error.message : 'Anmeldung fehlgeschlagen.' }
  }
}
