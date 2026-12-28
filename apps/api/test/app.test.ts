import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { loadEnv } from '../src/env.ts'
import { createUserAccount, updateUserAccount } from '../src/users.ts'
import { api, cookieHeader, createTestApp, json, signIn, TEST_ORIGIN } from './helpers.ts'

let t: Awaited<ReturnType<typeof createTestApp>>
beforeAll(async () => {
  t = await createTestApp()
})
afterAll(() => t.close())

describe('system', () => {
  it('GET /health reports db up', async () => {
    const res = await t.app.request('/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', db: 'up' })
  })

  it('GET /openapi.json is an OpenAPI 3.1 document including /health', async () => {
    const res = await t.app.request('/openapi.json')
    const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> }
    expect(doc.openapi).toBe('3.1.0')
    expect(doc.paths['/health']).toBeDefined()
  })

  it('returns JSON for unknown routes', async () => {
    const res = await t.app.request('/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: 'not_found' })
  })

  it('answers CORS preflight for the web origin only', async () => {
    const ok = await t.app.request('/health', {
      method: 'OPTIONS',
      headers: { origin: TEST_ORIGIN, 'access-control-request-method': 'GET' },
    })
    expect(ok.headers.get('access-control-allow-origin')).toBe(TEST_ORIGIN)
    expect(ok.headers.get('access-control-allow-credentials')).toBe('true')
    const bad = await t.app.request('/health', {
      method: 'OPTIONS',
      headers: { origin: 'http://evil.example', 'access-control-request-method': 'GET' },
    })
    expect(bad.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('auth', () => {
  const creds = { email: 'anna@example.com', password: 'correct-horse-battery', name: 'Anna' }
  const signUp = (app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, email: string, extra = {}) =>
    app.request('/api/auth/sign-up/email', json({ email, password: 'correct-horse-battery', name: email, ...extra }))

  it('rejects protected route without a session', async () => {
    const res = await t.app.request('/api/me')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized', message: 'Nicht angemeldet' })
  })

  it('has no sign-up – not even for the first user of an installation', async () => {
    const fresh = await createTestApp()
    try {
      const res = await signUp(fresh.app, 'first@example.com')
      expect(res.status).toBeGreaterThanOrEqual(400)
      expect((await signUp(fresh.app, 'x@example.com', { role: 'admin' })).status).toBeGreaterThanOrEqual(400)
      const signedIn = await fresh.app.request('/api/auth/sign-in/email', json({ email: 'first@example.com', password: 'correct-horse-battery' }))
      expect(signedIn.status).toBe(401)
    } finally {
      await fresh.close()
    }
  })

  it('signs in a user created by user:create and authenticates with the session cookie', async () => {
    await createUserAccount(t.auth, { ...creds, role: 'user' })
    const signIn = await t.app.request('/api/auth/sign-in/email', json({ email: creds.email, password: creds.password }))
    expect(signIn.status).toBe(200)
    const cookie = cookieHeader(signIn)
    expect(cookie).toContain('session_token')

    const me = await t.app.request('/api/me', { headers: { cookie } })
    expect(me.status).toBe(200)
    // first user of the installation → admin
    expect(await me.json()).toMatchObject({ email: creds.email, name: 'Anna', role: 'admin', authMethod: 'session' })
  })

  it('rejects a wrong password', async () => {
    const res = await t.app.request(
      '/api/auth/sign-in/email',
      json({ email: creds.email, password: 'wrong-password-123' }),
    )
    expect(res.status).toBe(401)
  })
})

describe('user:create', () => {
  it('creates users with roles, rejects duplicates and short passwords, updates role and password', async () => {
    const t2 = await createTestApp()
    try {
      expect(await createUserAccount(t2.auth, { email: 'a@example.com', name: 'A', password: 'correct-horse-battery', role: 'user' })).toMatchObject({
        role: 'admin', // first user of an installation
      })
      const created = await createUserAccount(t2.auth, { email: 'Berta@Example.com', name: 'Berta', password: 'correct-horse-battery', role: 'user' })
      expect(created).toMatchObject({ email: 'berta@example.com', role: 'user', created: true })
      await expect(createUserAccount(t2.auth, { email: 'berta@example.com', name: 'B', password: 'correct-horse-battery', role: 'user' })).rejects.toThrow(
        'bereits',
      )
      await expect(createUserAccount(t2.auth, { email: 'c@example.com', name: 'C', password: 'short', role: 'user' })).rejects.toThrow('mindestens 10')
      const signedIn = await t2.app.request('/api/auth/sign-in/email', json({ email: 'berta@example.com', password: 'correct-horse-battery' }))
      expect(signedIn.status).toBe(200)
      const me = await t2.app.request('/api/me', { headers: { cookie: cookieHeader(signedIn) } })
      expect(await me.json()).toMatchObject({ role: 'user' })

      // --update: promote + new password
      expect(await updateUserAccount(t2.auth, { email: 'berta@example.com', role: 'admin', password: 'another-long-password' })).toMatchObject({
        role: 'admin',
        created: false,
      })
      const again = await t2.app.request('/api/auth/sign-in/email', json({ email: 'berta@example.com', password: 'another-long-password' }))
      expect(again.status).toBe(200)
      const me2 = await t2.app.request('/api/me', { headers: { cookie: cookieHeader(again) } })
      expect(await me2.json()).toMatchObject({ role: 'admin' })
    } finally {
      await t2.close()
    }
  })

  it('a password reset ends all sessions of the user (a role change does not); API keys stay valid', async () => {
    const t2 = await createTestApp()
    try {
      const other = await signIn(t2, 'andere@example.com')
      const cookie = await signIn(t2, 'berta@example.com')
      const created = await t2.app.request('/api/auth/api-key/create', {
        method: 'POST',
        headers: { cookie, origin: TEST_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Claude' }),
      })
      const { key } = (await created.json()) as { key: string }
      const status = async (headers: Record<string, string>) => (await t2.app.request('/api/me', { headers })).status

      await updateUserAccount(t2.auth, { email: 'berta@example.com', role: 'admin' })
      expect(await status({ cookie })).toBe(200)
      await updateUserAccount(t2.auth, { email: 'berta@example.com', password: 'another-long-password' })
      expect(await status({ cookie })).toBe(401)
      expect(await status({ cookie: other })).toBe(200)
      expect(await status({ 'x-api-key': key })).toBe(200)
    } finally {
      await t2.close()
    }
  })
})

describe('roles', () => {
  it('lets only admins change settings, number ranges and run imports', async () => {
    const t2 = await createTestApp()
    try {
      const admin = api(t2.app, await signIn(t2, 'admin@example.com'))
      const user = api(t2.app, await signIn(t2, 'user@example.com'))
      for (const [method, path, body] of [
        ['PUT', '/api/settings/company', company],
        ['PUT', '/api/settings/number-ranges', { INVOICE: { pattern: 'R-{SEQ}' } }],
        ['POST', '/api/import/legacy', { dump: [], dryRun: true }],
      ] as const) {
        const res = await user(method, path, body)
        expect(res.status, `${method} ${path}`).toBe(403)
        expect(await res.json()).toMatchObject({ error: 'forbidden', message: expect.stringContaining('Administratoren') })
      }
      expect((await admin('PUT', '/api/settings/number-ranges', { INVOICE: { pattern: 'R-{SEQ}' } })).status).toBe(200)
      expect((await admin('POST', '/api/import/legacy', { dump: [], dryRun: true })).status).toBe(200)
    } finally {
      await t2.close()
    }
  })
})

describe('API keys (agents)', () => {
  it('creates an agent key; REST requests with it get the agent restrictions', async () => {
    const t2 = await createTestApp()
    try {
      const cookie = await signIn(t2, 'owner@example.com') // admin
      const created = await t2.app.request('/api/auth/api-key/create', {
        method: 'POST',
        headers: { cookie, origin: TEST_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Claude' }),
      })
      expect(created.status).toBe(200)
      const { key, permissions } = (await created.json()) as { key: string; permissions: unknown }
      expect(key).toMatch(/^hte_/)
      expect(permissions).toEqual({ scope: ['agent'] })
      // Permissions can't be chosen by the client.
      const escalate = await t2.app.request('/api/auth/api-key/create', {
        method: 'POST',
        headers: { cookie, origin: TEST_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'x', permissions: { scope: ['admin'] } }),
      })
      expect(escalate.status).toBe(400)

      const withKey = (method: string, path: string, body?: unknown, header: 'x-api-key' | 'bearer' = 'x-api-key') =>
        t2.app.request(path, {
          method,
          headers: {
            ...(header === 'x-api-key' ? { 'x-api-key': key } : { authorization: `Bearer ${key}` }),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      expect(await (await withKey('GET', '/api/me')).json()).toMatchObject({ email: 'owner@example.com', role: 'admin', authMethod: 'api_key' })
      expect((await withKey('GET', '/api/me', undefined, 'bearer')).status).toBe(200)
      const bad = await t2.app.request('/api/me', { headers: { 'x-api-key': 'hte_wrong' } })
      expect(bad.status).toBe(401)
      expect(await bad.json()).toMatchObject({ error: 'unauthorized' })

      // Drafts only – even though the key belongs to an admin.
      const draft = await withKey('POST', '/api/documents', { type: 'INVOICE', date: '2027-03-01', customer: { name: 'Max', address: 'Linz' } })
      expect(draft.status).toBe(201)
      const { document } = (await draft.json()) as { document: { id: string; version: number } }
      // A document a person marked as sent (not issued): agents may neither change nor delete it.
      const session = api(t2.app, cookie)
      const sent = (await (await session('POST', '/api/documents', { type: 'OFFER', status: 'SENT' })).json()) as { document: { id: string } }
      const denied: [string, string, unknown?][] = [
        ['POST', '/api/documents', { type: 'INVOICE', status: 'SENT' }],
        ['POST', '/api/documents', { type: 'OFFER', number: 'A-1' }],
        ['PATCH', `/api/documents/${document.id}`, { version: 1, number: '2027-001' }],
        ['PATCH', `/api/documents/${document.id}`, { version: 1, status: 'SENT' }],
        ['PATCH', `/api/documents/${sent.document.id}`, { version: 1, subject: 'x' }],
        ['DELETE', `/api/documents/${sent.document.id}`],
        ['PUT', '/api/settings/company', company],
        ['POST', '/api/import/legacy', { dump: [], dryRun: true }],
      ]
      for (const [method, path, body] of denied) {
        const res = await withKey(method, path, body)
        expect(res.status, `${method} ${path}`).toBe(403)
        expect(await res.json()).toMatchObject({ error: 'forbidden' })
      }
      expect((await withKey('PATCH', `/api/documents/${document.id}`, { version: 1, subject: 'ok' })).status).toBe(200)
      // Drafts that were never issued may be deleted by agents.
      expect((await withKey('DELETE', `/api/documents/${document.id}`)).status).toBe(200)
      // The same session user may do all of this.
      expect((await session('DELETE', `/api/documents/${sent.document.id}`)).status).toBe(200)
      // API keys don't open Better Auth endpoints (no session from a key).
      expect((await withKey('GET', '/api/auth/get-session')).status).toBe(200)
      expect(await (await withKey('GET', '/api/auth/get-session')).json()).toBeNull()
    } finally {
      await t2.close()
    }
  })
})

describe('request limits and error shape', () => {
  it('rejects bodies over 1 MB (import: more), malformed JSON, all as JSON errors', async () => {
    const t2 = await createTestApp({ bodyLimits: { default: 1024, import: 64 * 1024 } })
    try {
      const call = api(t2.app, await signIn(t2))
      const big = await call('POST', '/api/documents', { type: 'OFFER', subject: 'x'.repeat(2000) })
      expect(big.status).toBe(413)
      expect(await big.json()).toEqual({ error: 'payload_too_large', message: expect.stringContaining('zu groß') })
      const importOk = await call('POST', '/api/import/legacy', { dump: [], dryRun: true, pad: 'x'.repeat(2000) })
      expect(importOk.status).toBe(200)
      const importBig = await call('POST', '/api/import/legacy', { dump: [], dryRun: true, pad: 'x'.repeat(70 * 1024) })
      expect(importBig.status).toBe(413)

      const cookie = await signIn(t2)
      const malformed = await t2.app.request('/api/documents', {
        method: 'POST',
        headers: { cookie, origin: TEST_ORIGIN, 'content-type': 'application/json' },
        body: '{"type": "OFFER",',
      })
      expect(malformed.status).toBe(400)
      expect(await malformed.json()).toEqual({ error: 'invalid_json', message: 'Ungültiges JSON im Request-Body.' })
    } finally {
      await t2.close()
    }
  })

  it('import and catalog upload check the sign-in before reading the body', async () => {
    const t2 = await createTestApp({ bodyLimits: { import: 64 * 1024, catalog: 64 * 1024 } })
    try {
      const cookie = await signIn(t2)
      /** Body without Content-Length, far above the limits; counts the chunks that were read. */
      const send = async (path: string, headers: Record<string, string>) => {
        let chunks = 0
        const body = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (++chunks > 100) controller.close()
              else controller.enqueue(new Uint8Array(16 * 1024))
            },
          },
          { highWaterMark: 0 },
        )
        const res = await t2.app.request(path, {
          method: 'POST',
          headers: { origin: TEST_ORIGIN, ...headers },
          body,
          duplex: 'half',
        } as RequestInit)
        return { res, chunks }
      }
      for (const path of ['/api/import/legacy', '/api/suppliers/x/catalog-imports']) {
        const anonymous = await send(path, {})
        expect(anonymous.res.status, path).toBe(401)
        expect(anonymous.chunks, path).toBe(0)
        // Readable for the web app on another origin.
        expect(anonymous.res.headers.get('access-control-allow-origin')).toBe(TEST_ORIGIN)
        // Signed in: the limit still applies.
        expect((await send(path, { cookie })).res.status, path).toBe(413)
      }
    } finally {
      await t2.close()
    }
  })

  it('uses the default limit of 1 MB', async () => {
    const t2 = await createTestApp()
    try {
      const call = api(t2.app, await signIn(t2))
      const res = await call('POST', '/api/documents', { type: 'OFFER', subject: 'x'.repeat(1024 * 1024) })
      expect(res.status).toBe(413)
    } finally {
      await t2.close()
    }
  })
})

describe('environment', () => {
  const base = {
    BETTER_AUTH_SECRET: 'a-real-secret-that-is-long-enough-123456',
    BETTER_AUTH_URL: 'http://localhost:3000',
    DATABASE_URL: 'postgres://invoice:pw@localhost:5432/invoice',
  }

  it('has file storage defaults (directory, 20 MB, agents 5 MB)', () => {
    expect(loadEnv(base)).toMatchObject({ FILE_STORAGE_DIR: './data/files', FILE_MAX_MB: 20, AGENT_FILE_MAX_MB: 5 })
    expect(loadEnv({ ...base, FILE_MAX_MB: '50' }).FILE_MAX_MB).toBe(50)
  })

  it('rejects the placeholders of .env.example in production', () => {
    const placeholderSecret = 'change-me-to-a-long-random-string-32chars-min'
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', BETTER_AUTH_SECRET: placeholderSecret })).toThrow(/BETTER_AUTH_SECRET.*placeholder/)
    expect(() =>
      loadEnv({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://invoice:change-me@db:5432/invoice' }),
    ).toThrow(/DATABASE_PASSWORD.*placeholder/)
    expect(() =>
      loadEnv({ ...base, DATABASE_URL: undefined, NODE_ENV: 'production', DATABASE_HOST: 'db', DATABASE_USER: 'u', DATABASE_PASSWORD: 'change-me', DATABASE_NAME: 'd' }),
    ).toThrow(/placeholder/)
    expect(loadEnv({ ...base, BETTER_AUTH_SECRET: placeholderSecret }).NODE_ENV).toBe('development') // allowed outside production
    expect(loadEnv({ ...base, NODE_ENV: 'production' }).NODE_ENV).toBe('production')
  })

  it('builds DATABASE_URL from parts with special characters', () => {
    const env = loadEnv({
      ...base,
      DATABASE_URL: '',
      DATABASE_HOST: 'db',
      DATABASE_USER: 'invoice',
      DATABASE_PASSWORD: 'p@ss/w:rd#%?',
      DATABASE_NAME: 'invoice',
    })
    expect(env.DATABASE_URL).toBe('postgres://invoice:p%40ss%2Fw%3Ard%23%25%3F@db:5432/invoice')
    expect(decodeURIComponent(new URL(env.DATABASE_URL).password)).toBe('p@ss/w:rd#%?')
    expect(() => loadEnv({ ...base, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/)
  })
})
