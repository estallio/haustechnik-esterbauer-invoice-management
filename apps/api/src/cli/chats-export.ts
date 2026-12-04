// Exports the stored assistant chats as JSON Lines (one chat per line) – for evals, few-shot context and analysis.
//
//   pnpm --filter @hte/api chats:export [--user anna@example.com] [--since 2027-01-01] > chats.jsonl
//   docker compose exec api node --import tsx src/cli/chats-export.ts … > chats.jsonl
//
// Each line: { chatId, userEmail, title, createdAt, updatedAt, messageCount, messages }. `--since`: chats changed on or
// after that day (00:00 UTC). Only the JSON lines go to stdout; progress and errors go to stderr.
// The chats contain customer data – treat the file like a database backup.
import { parseArgs } from 'node:util'
import { openDatabase } from '../db/client.ts'
import { loadEnv } from '../env.ts'
import { exportAssistantChats } from '../services/assistantChats.ts'

const USAGE = `Usage: chats:export [--user <email>] [--since <YYYY-MM-DD>]   (JSON Lines to stdout)`

/** Writes to stdout and waits when its buffer is full (large exports piped to a file or another program). */
function writeOut(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(text, (error) => (error ? reject(error) : resolve()))
  })
}

async function main() {
  const { values } = parseArgs({
    options: {
      user: { type: 'string' },
      since: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help) {
    console.error(USAGE)
    process.exit(0)
  }
  const env = loadEnv()
  const { db, close } = await openDatabase(env.DATABASE_URL, { migrate: false })
  try {
    let count = 0
    const filter = { ...(values.user ? { userEmail: values.user } : {}), ...(values.since ? { since: values.since } : {}) }
    for await (const record of exportAssistantChats(db, filter)) {
      await writeOut(`${JSON.stringify(record)}\n`)
      count++
      if (count % 100 === 0) console.error(`… ${count} Chats`)
    }
    console.error(`Exportiert: ${count} ${count === 1 ? 'Chat' : 'Chats'}`)
  } finally {
    await close()
  }
}

main().catch((error: unknown) => {
  console.error(`Fehler: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
