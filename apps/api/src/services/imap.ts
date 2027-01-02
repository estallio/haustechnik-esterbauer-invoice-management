// Reading a mailbox over IMAP (read-only), encrypted only.
import { ImapFlow } from 'imapflow'
import type { ImapFlowOptions } from 'imapflow'

export interface MailboxLogin {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
  folder: string
}

export interface MailboxClient {
  /** Messages in the folder. */
  readonly count: number
  /** Mails received since `since` whose id `skip` does not reject, oldest first, with their raw source. */
  messages(since: Date, skip: (messageId: string) => boolean): AsyncIterable<{ messageId: string; raw: Uint8Array }>
  close(): Promise<void>
}

export type MailboxConnector = (login: MailboxLogin) => Promise<MailboxClient>

/** Longest wait for the server's goodbye. */
const LOGOUT_TIMEOUT_MS = 5_000

/** The parts of `ImapFlow` used here (tests pass a stand-in). */
type ImapClient = Pick<ImapFlow, 'connect' | 'mailboxOpen' | 'search' | 'fetch' | 'fetchOne' | 'logout' | 'close' | 'on'>

/** Real IMAP connection, folder opened read-only (EXAMINE). */
export const imapConnector =
  (create: (options: ImapFlowOptions) => ImapClient): MailboxConnector =>
  async (login) => {
    const client = create({
      host: login.host,
      port: login.port,
      secure: login.secure,
      // Without TLS from the start STARTTLS is required: the password never goes over an open connection.
      ...(login.secure ? {} : { doSTARTTLS: true }),
      auth: { user: login.username, pass: login.password },
      logger: false,
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
    })
    // A lost connection is an 'error' event; without a listener it would end the whole process. Every step below races
    // against it, so a check never waits for an answer that cannot come any more.
    const lost = new Promise<never>((_, reject) => {
      client.on('error', (error: Error) => reject(error))
      client.on('close', () => reject(new Error('Verbindung zum Postfach unterbrochen.')))
    })
    lost.catch(() => {})
    const step = <R>(answer: Promise<R>): Promise<R> => Promise.race([answer, lost])
    try {
      await step(client.connect())
      const box = await step(client.mailboxOpen(login.folder, { readOnly: true }))
      return {
        count: box.exists,
        async *messages(since, skip) {
          const uids = await step(client.search({ since }, { uid: true }))
          if (!uids) throw new Error('Das Postfach lässt sich nicht durchsuchen.')
          if (!uids.length) return
          const wanted: number[] = []
          const list = client.fetch(uids, { uid: true, envelope: true }, { uid: true })[Symbol.asyncIterator]()
          for (let next = await step(list.next()); !next.done; next = await step(list.next())) {
            const msg = next.value
            const id = msg.envelope?.messageId || `uid:${box.uidValidity}:${msg.uid}`
            if (!skip(id)) wanted.push(msg.uid)
          }
          for (const uid of wanted) {
            const msg = await step(client.fetchOne(String(uid), { uid: true, envelope: true, source: true }, { uid: true }))
            if (msg && msg.source) yield { messageId: msg.envelope?.messageId || `uid:${box.uidValidity}:${uid}`, raw: msg.source }
          }
        },
        async close() {
          const timeout = new Promise((resolve) => setTimeout(resolve, LOGOUT_TIMEOUT_MS).unref())
          await Promise.race([client.logout(), lost, timeout]).catch(() => {})
          client.close()
        },
      }
    } catch (error) {
      client.close()
      throw error
    }
  }

export const connectImap: MailboxConnector = imapConnector((options) => new ImapFlow(options))

