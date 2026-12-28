// Creates (or with --update changes) a user – the only way to create users (there is no sign-up). The first user
// of an installation becomes admin.
//
//   pnpm --filter @hte/api user:create --email anna@example.com --name "Anna Muster" [--role admin|user]
//   docker compose exec api node --import tsx src/cli/user-create.ts --email … --name …
//
// The password is read from the terminal (hidden), from stdin (`--password-stdin`, e.g. `echo … | …`) or from the
// environment variable HTE_USER_PASSWORD – never from a command-line argument (shell history).
// `--update`: set a new password and/or role of an existing user (password reset, promote to admin). A new password ends
// all sessions of the user; API keys stay valid.
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { createAuth } from '../auth.ts'
import { openDatabase } from '../db/client.ts'
import type { UserRole } from '../db/schema/index.ts'
import { loadEnv } from '../env.ts'
import { createUserAccount, updateUserAccount } from '../users.ts'

const USAGE = `Usage: user:create --email <email> --name <name> [--role admin|user] [--password-stdin] [--update]`

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
}

/** Prompts for a password without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    const output = rl as unknown as { _writeToOutput: (text: string) => void }
    let prompted = false
    output._writeToOutput = (text: string) => {
      if (!prompted) {
        process.stdout.write(text)
        prompted = true
      }
    }
    rl.question(question, (answer) => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
  })
}

async function readPassword(fromStdin: boolean, required: boolean): Promise<string | undefined> {
  if (process.env.HTE_USER_PASSWORD) return process.env.HTE_USER_PASSWORD
  if (fromStdin) return readStdin()
  if (!process.stdin.isTTY) {
    if (required) throw new Error('Kein Passwort: im Terminal ausführen, --password-stdin oder HTE_USER_PASSWORD verwenden.')
    return undefined
  }
  const first = await promptHidden('Passwort: ')
  if (!first && !required) return undefined
  const second = await promptHidden('Passwort wiederholen: ')
  if (first !== second) throw new Error('Die Passwörter stimmen nicht überein.')
  return first
}

async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string' },
      'password-stdin': { type: 'boolean', default: false },
      update: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help || !values.email || (!values.update && !values.name)) {
    console.log(USAGE)
    process.exit(values.help ? 0 : 2)
  }
  const role = values.role as UserRole | undefined
  const password = await readPassword(values['password-stdin'], !values.update)

  const env = loadEnv()
  const { db, close } = await openDatabase(env.DATABASE_URL, { migrate: false })
  try {
    const auth = createAuth(db, env)
    const account = values.update
      ? await updateUserAccount(auth, { email: values.email, ...(password ? { password } : {}), ...(role ? { role } : {}) })
      : await createUserAccount(auth, { email: values.email, name: values.name!, password: password!, role: role ?? 'user' })
    console.log(`${account.created ? 'Benutzer angelegt' : 'Benutzer geändert'}: ${account.email} (${account.name}), Rolle ${account.role}`)
    if (values.update && password) {
      console.log('Neues Passwort gesetzt: alle Sitzungen des Benutzers wurden beendet.')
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
