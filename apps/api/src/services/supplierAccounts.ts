// Portal logins of the installer at the suppliers (Einstellungen → Lieferanten). Used by the download adapters and
// later the live search. Only admins may see or change them (never agents); the password is stored encrypted and is
// only decrypted for the server's own fetches (`supplierCredentials`), never returned by the API.
import { eq } from 'drizzle-orm'
import { supplierAccounts, suppliers } from '../db/schema/index.ts'
import { SupplierAccountInputSchema } from './catalogSchemas.ts'
import type { SupplierAccount, SupplierAccountInput } from './catalogSchemas.ts'
import { nowOf } from './context.ts'
import type { ServiceContext } from './context.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { requireAdmin } from './permissions.ts'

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
