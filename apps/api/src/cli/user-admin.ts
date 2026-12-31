// pnpm user:code --email anna@example.com            prints a sign-in code (first sign-in, or when no mail arrives)
// pnpm user:delete --email anna@example.com --yes    deletes a user with sessions, API keys and assistant chats
import { parseArgs } from 'node:util'
import { createAuth } from '../auth.ts'
import { openDatabase } from '../db/client.ts'
import { loadEnv } from '../env.ts'
import { LOGIN_CODE_MINUTES } from '../services/loginMail.ts'
import { deleteUserAccount, issueLoginCode } from '../users.ts'

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { email: { type: 'string' }, yes: { type: 'boolean', default: false } },
  })
  const [command] = positionals
  if ((command !== 'code' && command !== 'delete') || !values.email) {
    console.log('Usage: user:code --email <email>\n       user:delete --email <email> --yes')
    process.exit(2)
  }
  if (command === 'delete' && !values.yes) {
    throw new Error('Löscht den Benutzer mit Sitzungen, API-Schlüsseln und Assistent-Chats (Belege und Kunden bleiben). Zum Bestätigen --yes anhängen.')
  }
  const env = loadEnv()
  const { db, close } = await openDatabase(env.DATABASE_URL, { migrate: false })
  try {
    const auth = createAuth(db, env)
    if (command === 'code') {
      console.log(`Anmeldecode: ${await issueLoginCode(auth, values.email)} (gilt ${LOGIN_CODE_MINUTES} Minuten)`)
      console.log('Auf der Anmeldeseite die E-Mail eingeben und „Ich habe schon einen Code“ wählen.')
    } else {
      const account = await deleteUserAccount(auth, values.email)
      console.log(`Benutzer gelöscht: ${account.email} (${account.name})`)
    }
  } finally {
    await close()
  }
}

main().catch((error: unknown) => {
  console.error(`Fehler: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
