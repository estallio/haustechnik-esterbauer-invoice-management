// Creates (or with --update changes) a user – the only way to create users (there is no sign-up). The first user
// of an installation becomes admin. Users have no password: they sign in with a code sent to their e-mail address.
//
//   pnpm --filter @hte/api user:create --email anna@example.com --name "Anna Muster" [--role admin|user]
//   docker compose exec api pnpm user:create --email … --name …
//
// `--update`: change role (`--role`) or e-mail address (`--new-email`, ends all sessions) of an existing user, or end
// all sessions (`--sign-out`, e.g. a lost laptop). API keys stay valid.
import { parseArgs } from 'node:util'
import { createAuth } from '../auth.ts'
import { openDatabase } from '../db/client.ts'
import type { UserRole } from '../db/schema/index.ts'
import { loadEnv } from '../env.ts'
import { createUserAccount, updateUserAccount } from '../users.ts'

const USAGE = `Usage: user:create --email <email> --name <name> [--role admin|user]
       user:create --update --email <email> [--role admin|user] [--new-email <email>] [--sign-out]`

async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string' },
      update: { type: 'boolean', default: false },
      'new-email': { type: 'string' },
      'sign-out': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })
  const newEmail = values['new-email']
  const complete = values.update ? values.role || newEmail || values['sign-out'] : values.name && !newEmail && !values['sign-out']
  if (values.help || !values.email || !complete) {
    console.log(USAGE)
    process.exit(values.help ? 0 : 2)
  }
  const role = values.role as UserRole | undefined

  const env = loadEnv()
  const { db, close } = await openDatabase(env.DATABASE_URL, { migrate: false })
  try {
    const auth = createAuth(db, env)
    const account = values.update
      ? await updateUserAccount(auth, { email: values.email, signOut: values['sign-out'], ...(newEmail ? { newEmail } : {}), ...(role ? { role } : {}) })
      : await createUserAccount(auth, { email: values.email, name: values.name!, role: role ?? 'user' })
    console.log(`${account.created ? 'Benutzer angelegt' : 'Benutzer geändert'}: ${account.email} (${account.name}), Rolle ${account.role}`)
    if (values['sign-out'] || newEmail) {
      console.log('Alle Sitzungen des Benutzers wurden beendet.')
      console.log('Achtung: API-Schlüssel des Benutzers bleiben gültig – bei Bedarf einzeln löschen (POST /api/auth/api-key/delete).')
    }
  } finally {
    await close()
  }
}

main().catch((error: unknown) => {
  console.error(`Fehler: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
