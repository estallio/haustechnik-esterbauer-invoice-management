// Encryption of stored access data (supplier portals, Datanorm mailbox): AES-256-GCM with a key from the server
// environment. The database only ever holds the encrypted form; the API never returns it.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

export interface SecretBox {
  encrypt(plain: string): string
  /** Throws when the text was encrypted with another key or was changed. */
  decrypt(box: string): string
}

const VERSION = 'v1'

/**
 * Key for the access data: `SUPPLIER_SECRET_KEY` (32 bytes, Base64) if set, otherwise derived from
 * `BETTER_AUTH_SECRET` (HKDF). Changing the secret the key comes from makes stored access data unreadable.
 */
export function secretKeyFrom(env: { SUPPLIER_SECRET_KEY?: string | undefined; BETTER_AUTH_SECRET: string }): Buffer {
  if (env.SUPPLIER_SECRET_KEY) return Buffer.from(env.SUPPLIER_SECRET_KEY, 'base64')
  return Buffer.from(hkdfSync('sha256', env.BETTER_AUTH_SECRET, 'hte-supplier-accounts', 'access data v1', 32))
}

export function createSecretBox(key: Uint8Array): SecretBox {
  if (key.length !== 32) throw new Error('Der Schlüssel für Zugangsdaten muss 32 Bytes lang sein.')
  return {
    encrypt(plain) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.')
    },
    decrypt(box) {
      const [version, iv, tag, data] = box.split('.')
      if (version !== VERSION || !iv || !tag || data === undefined) throw new Error('Unbekanntes Format der Zugangsdaten.')
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
      decipher.setAuthTag(Buffer.from(tag, 'base64url'))
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')
    },
  }
}
