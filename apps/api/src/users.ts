// User administration (there is no HTTP sign-up): used by the CLI
// `pnpm --filter @hte/api user:create`. Passwords are hashed by Better Auth.
import type { Auth } from './auth.ts'
import { USER_ROLES } from './db/schema/index.ts'
import type { UserRole } from './db/schema/index.ts'

export const MIN_PASSWORD_LENGTH = 10

export interface UserAccountInput {
  email: string
  name: string
  password: string
  role: UserRole
}

export interface UserAccount {
  id: string
  email: string
  name: string
  role: UserRole
  created: boolean
}

function validate(input: Partial<UserAccountInput>): void {
  if (!input.email || !/^[^\s@]+@[^\s@]+$/.test(input.email)) throw new Error('Ungültige E-Mail-Adresse.')
  if (input.password !== undefined && input.password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.`)
  }
  if (input.role !== undefined && !USER_ROLES.includes(input.role)) throw new Error(`Rolle muss ${USER_ROLES.join(' oder ')} sein.`)
}

/** Creates a user with e-mail/password login. Fails if the e-mail exists. */
export async function createUserAccount(auth: Auth, input: UserAccountInput): Promise<UserAccount> {
  validate(input)
  if (!input.name.trim()) throw new Error('Der Name fehlt.')
  const ctx = await auth.$context
  const email = input.email.trim().toLowerCase()
  if (await ctx.internalAdapter.findUserByEmail(email)) throw new Error(`Es gibt bereits einen Benutzer ${email}.`)
  const hash = await ctx.password.hash(input.password)
  const user = await ctx.internalAdapter.createUser({ email, name: input.name.trim(), emailVerified: true, role: input.role }, { method: 'admin' })
  await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash })
  const role = (user as { role?: unknown }).role === 'admin' ? 'admin' : 'user'
  return { id: user.id, email: user.email, name: user.name, role, created: true }
}

/**
 * Changes password and/or role of an existing user (e.g. password reset, promote to admin). A new password signs the user
 * out everywhere (all sessions are deleted); API keys stay valid.
 */
export async function updateUserAccount(
  auth: Auth,
  input: { email: string; password?: string; role?: UserRole },
): Promise<UserAccount> {
  validate(input)
  const ctx = await auth.$context
  const email = input.email.trim().toLowerCase()
  const found = await ctx.internalAdapter.findUserByEmail(email, { includeAccounts: true })
  if (!found) throw new Error(`Es gibt keinen Benutzer ${email}.`)
  const { user, accounts } = found
  if (input.password !== undefined) {
    const hash = await ctx.password.hash(input.password)
    if (accounts.some((account) => account.providerId === 'credential')) await ctx.internalAdapter.updatePassword(user.id, hash)
    else await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash })
    await ctx.internalAdapter.deleteUserSessions(user.id)
  }
  let role: UserRole = (user as { role?: unknown }).role === 'admin' ? 'admin' : 'user'
  if (input.role !== undefined && input.role !== role) {
    await ctx.internalAdapter.updateUser(user.id, { role: input.role })
    role = input.role
  }
  return { id: user.id, email: user.email, name: user.name, role, created: false }
}
