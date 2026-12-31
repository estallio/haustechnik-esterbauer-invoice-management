// User administration (there is no HTTP sign-up): used by the CLIs `user:create`, `user:code` and `user:delete`. Users
// have no password; they sign in with a code sent to their e-mail address.
import type { Auth } from './auth.ts'
import { USER_ROLES } from './db/schema/index.ts'
import type { UserRole } from './db/schema/index.ts'

export interface UserAccountInput {
  email: string
  name: string
  role: UserRole
}

export interface UserAccountUpdate {
  email: string
  /** The address the codes go to from now on; ends all sessions. */
  newEmail?: string
  role?: UserRole
  /** End all sessions of the user (lost device). */
  signOut?: boolean
}

export interface UserAccount {
  id: string
  email: string
  name: string
  role: UserRole
  created: boolean
}

const roleOf = (user: unknown): UserRole => ((user as { role?: unknown }).role === 'admin' ? 'admin' : 'user')

function normalEmail(value: string): string {
  const email = value.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Ungültige E-Mail-Adresse.')
  return email
}

function checkRole(role: UserRole | undefined): void {
  if (role !== undefined && !USER_ROLES.includes(role)) throw new Error(`Rolle muss ${USER_ROLES.join(' oder ')} sein.`)
}

async function findUser(auth: Auth, value: string) {
  const ctx = await auth.$context
  const email = normalEmail(value)
  const found = await ctx.internalAdapter.findUserByEmail(email)
  if (!found) throw new Error(`Es gibt keinen Benutzer ${email}.`)
  return { ctx, user: found.user }
}

/** Creates a user. Fails if the e-mail exists. */
export async function createUserAccount(auth: Auth, input: UserAccountInput): Promise<UserAccount> {
  const email = normalEmail(input.email)
  checkRole(input.role)
  if (!input.name.trim()) throw new Error('Der Name fehlt.')
  const ctx = await auth.$context
  if (await ctx.internalAdapter.findUserByEmail(email)) throw new Error(`Es gibt bereits einen Benutzer ${email}.`)
  const user = await ctx.internalAdapter.createUser({ email, name: input.name.trim(), emailVerified: true, role: input.role }, { method: 'admin' })
  return { id: user.id, email: user.email, name: user.name, role: roleOf(user), created: true }
}

/** Changes e-mail address and/or role of a user, or ends the user's sessions. API keys stay valid. */
export async function updateUserAccount(auth: Auth, input: UserAccountUpdate): Promise<UserAccount> {
  checkRole(input.role)
  const { ctx, user } = await findUser(auth, input.email)
  let email = user.email
  if (input.newEmail !== undefined) {
    email = normalEmail(input.newEmail)
    if (email !== user.email && (await ctx.internalAdapter.findUserByEmail(email))) throw new Error(`Es gibt bereits einen Benutzer ${email}.`)
  }
  const role = input.role ?? roleOf(user)
  if (email !== user.email || role !== roleOf(user)) await ctx.internalAdapter.updateUser(user.id, { email, role })
  if (input.signOut || email !== user.email) await ctx.internalAdapter.deleteUserSessions(user.id)
  return { id: user.id, email, name: user.name, role, created: false }
}

/** A sign-in code for a user, for whoever has access to the server: first sign-in, or when no mail arrives. */
export async function issueLoginCode(auth: Auth, value: string): Promise<string> {
  const { user } = await findUser(auth, value)
  return auth.api.createVerificationOTP({ body: { email: user.email, type: 'sign-in' } })
}

/** Deletes a user with sessions, API keys and assistant chats. Documents and customers stay. */
export async function deleteUserAccount(auth: Auth, value: string): Promise<UserAccount> {
  const { ctx, user } = await findUser(auth, value)
  const role = roleOf(user)
  if (role === 'admin') {
    const users = await ctx.internalAdapter.listUsers()
    if (users.filter((u) => roleOf(u) === 'admin').length <= 1) throw new Error('Das ist der einzige Administrator – zuerst einen anderen anlegen.')
  }
  await ctx.internalAdapter.deleteUser(user.id)
  return { id: user.id, email: user.email, name: user.name, role, created: false }
}
