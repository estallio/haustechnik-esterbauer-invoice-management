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

  it('rejects protected route without a session', async () => {
    const res = await t.app.request('/api/me')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized', message: 'Nicht angemeldet' })
  })

  it('signs up, signs in and authenticates with the session cookie', async () => {
    const signUp = await t.app.request('/api/auth/sign-up/email', json(creds))
    expect(signUp.status).toBe(200)

    const signIn = await t.app.request(
      '/api/auth/sign-in/email',
      json({ email: creds.email, password: creds.password }),
    )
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

describe('auth with sign-up disabled (default)', () => {
  const signUp = (app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, email: string) =>
    app.request('/api/auth/sign-up/email', json({ email, password: 'correct-horse-battery', name: email }))

  it('allows only the first sign-up (admin); further users come from user:create', async () => {
    const closed = await createTestApp({ signUpEnabled: false })
    try {
      const first = await signUp(closed.app, 'first@example.com')
      expect(first.status).toBe(200)
      expect(((await first.json()) as { user: { role: string } }).user.role).toBe('admin')
      const second = await signUp(closed.app, 'second@example.com')
      expect(second.status).toBe(403)
      expect(await second.json()).toMatchObject({ code: 'SIGN_UP_DISABLED' })
      // role can't be chosen at sign-up
      const sneaky = await closed.app.request(
        '/api/auth/sign-up/email',
        json({ email: 'x@example.com', password: 'correct-horse-battery', name: 'X', role: 'admin' }),
      )
      expect(sneaky.status).toBeGreaterThanOrEqual(400)

      // CLI path (user:create): bypasses the closed sign-up
      const created = await createUserAccount(closed.auth, { email: 'Berta@Example.com', name: 'Berta', password: 'correct-horse-battery', role: 'user' })
      expect(created).toMatchObject({ email: 'berta@example.com', role: 'user', created: true })
      await expect(createUserAccount(closed.auth, { email: 'berta@example.com', name: 'B', password: 'correct-horse-battery', role: 'user' })).rejects.toThrow(
        'bereits',
      )
      await expect(createUserAccount(closed.auth, { email: 'c@example.com', name: 'C', password: 'short', role: 'user' })).rejects.toThrow('mindestens 10')
      const signedIn = await closed.app.request('/api/auth/sign-in/email', json({ email: 'berta@example.com', password: 'correct-horse-battery' }))
      expect(signedIn.status).toBe(200)
      const me = await closed.app.request('/api/me', { headers: { cookie: cookieHeader(signedIn) } })
      expect(await me.json()).toMatchObject({ role: 'user' })

      // --update: promote + new password
      expect(await updateUserAccount(closed.auth, { email: 'berta@example.com', role: 'admin', password: 'another-long-password' })).toMatchObject({
        role: 'admin',
        created: false,
      })
      const again = await closed.app.request('/api/auth/sign-in/email', json({ email: 'berta@example.com', password: 'another-long-password' }))
      expect(again.status).toBe(200)
      const me2 = await closed.app.request('/api/me', { headers: { cookie: cookieHeader(again) } })
      expect(await me2.json()).toMatchObject({ role: 'admin' })
    } finally {
      await closed.close()
    }
  })

  it('makes a user created by the CLI on an empty installation admin', async () => {
    const fresh = await createTestApp({ signUpEnabled: false })
    try {
      expect(await createUserAccount(fresh.auth, { email: 'a@example.com', name: 'A', password: 'correct-horse-battery', role: 'user' })).toMatchObject({
        role: 'admin',
      })
      expect((await signUp(fresh.app, 'b@example.com')).status).toBe(403)
    } finally {
      await fresh.close()
    }
  })
})

describe('roles', () => {
  it('lets only admins change settings, number ranges and run imports', async () => {
    const t2 = await createTestApp()
    try {
      const admin = api(t2.app, await signIn(t2.app, 'admin@example.com'))
      const user = api(t2.app, await signIn(t2.app, 'user@example.com'))
      for (const [method, path, body] of [
        ['PUT', '/api/settings/company', company],
        ['PUT', '/api/settings/number-ranges', { INVOICE: { pattern: 'R-{SEQ}' } }],
        ['PUT', '/api/settings/app', { agentsMayExport: true }],
        ['POST', '/api/import/legacy', { dump: [], dryRun: true }],
      ] as const) {
        const res = await user(method, path, body)
        expect(res.status, `${method} ${path}`).toBe(403)
        expect(await res.json()).toMatchObject({ error: 'forbidden', message: expect.stringContaining('Administratoren') })
      }
      expect((await admin('PUT', '/api/settings/number-ranges', { INVOICE: { pattern: 'R-{SEQ}' } })).status).toBe(200)
      expect(await (await admin('PUT', '/api/settings/app', { agentsMayExport: true })).json()).toEqual({ agentsMayExport: true })
      expect(await (await user('GET', '/api/settings/app')).json()).toEqual({ agentsMayExport: true })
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
      const cookie = await signIn(t2.app, 'owner@example.com') // admin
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
      const denied: [string, string, unknown?][] = [
        ['POST', '/api/documents', { type: 'INVOICE', status: 'SENT' }],
        ['POST', '/api/documents', { type: 'OFFER', number: 'A-1' }],
        ['PATCH', `/api/documents/${document.id}`, { version: 1, number: '2027-001' }],
        ['PATCH', `/api/documents/${document.id}`, { version: 1, status: 'SENT' }],
        ['DELETE', `/api/documents/${document.id}`],
        ['POST', `/api/documents/${document.id}/export`, {}],
        ['PUT', '/api/settings/company', company],
        ['PUT', '/api/settings/app', { agentsMayExport: true }],
        ['POST', '/api/import/legacy', { dump: [], dryRun: true }],
      ]
      for (const [method, path, body] of denied) {
        const res = await withKey(method, path, body)
        expect(res.status, `${method} ${path}`).toBe(403)
        expect(await res.json()).toMatchObject({ error: 'forbidden' })
      }
      expect((await withKey('PATCH', `/api/documents/${document.id}`, { version: 1, subject: 'ok' })).status).toBe(200)
      // The same session user may do all of this.
      expect((await api(t2.app, cookie)('DELETE', `/api/documents/${document.id}`)).status).toBe(200)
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
      const call = api(t2.app, await signIn(t2.app))
      const big = await call('POST', '/api/documents', { type: 'OFFER', subject: 'x'.repeat(2000) })
      expect(big.status).toBe(413)
      expect(await big.json()).toEqual({ error: 'payload_too_large', message: expect.stringContaining('zu groß') })
      const importOk = await call('POST', '/api/import/legacy', { dump: [], dryRun: true, pad: 'x'.repeat(2000) })
      expect(importOk.status).toBe(200)
      const importBig = await call('POST', '/api/import/legacy', { dump: [], dryRun: true, pad: 'x'.repeat(70 * 1024) })
      expect(importBig.status).toBe(413)

      const cookie = await signIn(t2.app)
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

  it('uses the default limit of 1 MB', async () => {
    const t2 = await createTestApp()
    try {
      const call = api(t2.app, await signIn(t2.app))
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

  it('closes the sign-up by default', () => {
    expect(loadEnv(base).AUTH_SIGN_UP_ENABLED).toBe(false)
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
