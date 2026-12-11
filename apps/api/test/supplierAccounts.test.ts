import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { supplierAccounts } from '../src/db/schema/index.ts'
import { createSupplier, deleteSupplier, getSupplier } from '../src/services/catalog.ts'
import { createSecretBox, secretKeyFrom } from '../src/services/secrets.ts'
import { deleteSupplierAccount, getSupplierAccount, setSupplierAccount, supplierCredentials } from '../src/services/supplierAccounts.ts'
import { api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

describe('Verschlüsselung der Zugangsdaten', () => {
  it('verschlüsselt jedes Mal anders und erkennt fremde Schlüssel und Änderungen', () => {
    const box = createSecretBox(randomBytes(32))
    const a = box.encrypt('geheim-ä')
    expect(a).not.toContain('geheim')
    expect(box.encrypt('geheim-ä')).not.toBe(a)
    expect(box.decrypt(a)).toBe('geheim-ä')
    expect(() => createSecretBox(randomBytes(32)).decrypt(a)).toThrow()
    const parts = a.split('.')
    parts[3] = Buffer.from('anders').toString('base64url')
    expect(() => box.decrypt(parts.join('.'))).toThrow()
  })

  it('nimmt SUPPLIER_SECRET_KEY oder leitet den Schlüssel aus BETTER_AUTH_SECRET ab', () => {
    const key = randomBytes(32)
    expect(secretKeyFrom({ SUPPLIER_SECRET_KEY: key.toString('base64'), BETTER_AUTH_SECRET: 'x'.repeat(32) })).toEqual(key)
    const derived = secretKeyFrom({ BETTER_AUTH_SECRET: 'x'.repeat(32) })
    expect(derived).toHaveLength(32)
    expect(secretKeyFrom({ BETTER_AUTH_SECRET: 'x'.repeat(32) })).toEqual(derived)
    expect(secretKeyFrom({ BETTER_AUTH_SECRET: 'y'.repeat(32) })).not.toEqual(derived)
  })
})

describe('Portal-Zugänge der Lieferanten', () => {
  let t: T
  let gc: string

  beforeAll(async () => {
    t = await createTestApp()
    gc = (await createSupplier(t.ctx, { name: 'GC Wagner' })).id
  })
  afterAll(() => t.close())

  it('speichert verschlüsselt, gibt das Passwort nie zurück und behält es ohne neues', async () => {
    expect(await getSupplierAccount(t.ctx, gc)).toBeNull()
    await expect(setSupplierAccount(t.ctx, gc, { username: 'hte' })).rejects.toMatchObject({ code: 'validation_error' })
    const saved = await setSupplierAccount(t.ctx, gc, { loginUrl: 'https://gconlineplus.at', username: 'hte', password: 'pw-1' })
    expect(saved).toEqual({
      supplierId: gc,
      loginUrl: 'https://gconlineplus.at',
      username: 'hte',
      hasPassword: true,
      updatedAt: expect.any(String),
    })
    expect(JSON.stringify(saved)).not.toContain('pw-1')
    const [{ stored } = { stored: '' }] = await t.db.select({ stored: supplierAccounts.passwordEncrypted }).from(supplierAccounts)
    expect(stored).toMatch(/^v1\./)
    expect(stored).not.toContain('pw-1')
    expect(await supplierCredentials(t.ctx, gc)).toEqual({ loginUrl: 'https://gconlineplus.at', username: 'hte', password: 'pw-1' })

    await setSupplierAccount(t.ctx, gc, { username: 'hte2' })
    expect(await supplierCredentials(t.ctx, gc)).toMatchObject({ username: 'hte2', password: 'pw-1', loginUrl: 'https://gconlineplus.at' })
    expect((await getSupplier(t.ctx, gc)).hasAccount).toBe(true)
  })

  it('meldet Zugangsdaten mit fremdem Schlüssel verständlich', async () => {
    const other = { ...t.ctx, secrets: createSecretBox(randomBytes(32)) }
    await expect(supplierCredentials(other, gc)).rejects.toThrow(/entschlüsseln/)
  })

  it('erlaubt das nur Administratoren, nie Agents', async () => {
    const agent = { ...t.ctx, actor: { kind: 'agent' as const, role: 'admin' as const } }
    const user = { ...t.ctx, actor: { kind: 'user' as const, role: 'user' as const } }
    for (const ctx of [agent, user]) {
      await expect(getSupplierAccount(ctx, gc)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(setSupplierAccount(ctx, gc, { username: 'x', password: 'y' })).rejects.toMatchObject({ code: 'forbidden' })
      await expect(deleteSupplierAccount(ctx, gc)).rejects.toMatchObject({ code: 'forbidden' })
    }
  })

  it('löscht den Zugang mit dem Lieferanten', async () => {
    const tmp = (await createSupplier(t.ctx, { name: 'Wegwerf' })).id
    await setSupplierAccount(t.ctx, tmp, { username: 'a', password: 'b' })
    await deleteSupplier(t.ctx, tmp)
    expect(await supplierCredentials(t.ctx, tmp)).toBeNull()
    expect(await deleteSupplierAccount(t.ctx, gc)).toEqual({ deleted: true })
    expect(await getSupplierAccount(t.ctx, gc)).toBeNull()
  })

  it('über REST: Admin setzt, liest ohne Passwort; normale Benutzer dürfen nicht', async () => {
    const admin = api(t.app, await signIn(t, 'admin@example.com', 'admin'))
    const put = await admin('PUT', `/api/suppliers/${gc}/account`, {
      loginUrl: 'https://x.example',
      username: 'u',
      password: 'geheim-rest',
    })
    expect(put.status).toBe(200)
    const get = await admin('GET', `/api/suppliers/${gc}/account`)
    const body = await get.text()
    expect(body).toContain('"username":"u"')
    expect(body).not.toContain('geheim-rest')
    expect((await admin('PUT', `/api/suppliers/${gc}/account`, { loginUrl: 'ftp://x', username: 'u' })).status).toBe(422)
    const user = api(t.app, await signIn(t, 'user@example.com', 'user'))
    expect((await user('GET', `/api/suppliers/${gc}/account`)).status).toBe(403)
  })
})
