import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { loadEnv } from '../src/env.ts'
import { MAX_CODES_PER_HOUR } from '../src/auth.ts'
import { createLoginMailer, loginCodeMail } from '../src/services/loginMail.ts'
import { createUserAccount, deleteUserAccount, issueLoginCode, updateUserAccount } from '../src/users.ts'
import { api, cookieHeader, createTestApp, json, signIn, signInWithCode, TEST_ORIGIN } from './helpers.ts'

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
  const requestCode = (app: Awaited<ReturnType<typeof createTestApp>>['app'], email: string, type = 'sign-in') =>
    app.request('/api/auth/email-otp/send-verification-otp', json({ email, type }))
  const enter = (app: Awaited<ReturnType<typeof createTestApp>>['app'], email: string, otp: string) =>
    app.request('/api/auth/sign-in/email-otp', json({ email, otp }))
  const codeOf = async (res: Response) => ((await res.json()) as { code?: string }).code
  const wrong = (code: string) => (code === '000000' ? '000001' : '000000')

  async function withMail(run: (t: Awaited<ReturnType<typeof createTestApp>>, sent: { email: string; code: string }[]) => Promise<void>) {
    const sent: { email: string; code: string }[] = []
    const fresh = await createTestApp({ sendLoginCode: async (email, code) => void sent.push({ email, code }) })
    try {
      await createUserAccount(fresh.auth, { email: 'anna@example.com', name: 'Anna', role: 'user' })
      await run(fresh, sent)
    } finally {
      await fresh.close()
    }
  }

  it('rejects protected route without a session', async () => {
    const res = await t.app.request('/api/me')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized', message: 'Nicht angemeldet' })
  })

  it('signs in with the 6-digit code from the e-mail, once', () =>
    withMail(async (t2, sent) => {
      expect((await requestCode(t2.app, 'Anna@Example.com')).status).toBe(200)
      expect(sent).toEqual([{ email: 'anna@example.com', code: expect.stringMatching(/^\d{6}$/) }])
      const { code } = sent[0]!
      const signedIn = await enter(t2.app, 'anna@example.com', code)
      expect(signedIn.status).toBe(200)
      expect(signedIn.headers.getSetCookie().join()).toMatch(/session_token=.*Max-Age=31536000.*HttpOnly/i) // a year
      const me = await t2.app.request('/api/me', { headers: { cookie: cookieHeader(signedIn) } })
      // first user of the installation → admin
      expect(await me.json()).toMatchObject({ email: 'anna@example.com', name: 'Anna', role: 'admin', authMethod: 'session' })
      expect((await enter(t2.app, 'anna@example.com', code)).status).toBe(400)
    }))

  it('a new code replaces the old one; the code is void after 3 wrong tries and stored only as a hash', () =>
    withMail(async (t2, sent) => {
      await requestCode(t2.app, 'anna@example.com')
      const rows = await t2.db.query.verification.findMany()
      expect(JSON.stringify(rows)).not.toContain(sent[0]!.code)
      await requestCode(t2.app, 'anna@example.com')
      const { code } = sent[1]!
      for (let i = 0; i < 3; i++) expect(await codeOf(await enter(t2.app, 'anna@example.com', wrong(code)))).toBe('INVALID_OTP')
      expect(await codeOf(await enter(t2.app, 'anna@example.com', code))).toBe('TOO_MANY_ATTEMPTS')
      expect((await enter(t2.app, 'anna@example.com', code)).status).toBeGreaterThanOrEqual(400)
    }))

  it('the code expires after 10 minutes', () =>
    withMail(async (t2, sent) => {
      await requestCode(t2.app, 'anna@example.com')
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 })
      try {
        expect((await enter(t2.app, 'anna@example.com', sent[0]!.code)).status).toBe(400)
      } finally {
        vi.useRealTimers()
      }
    }))

  it('using the app extends session and cookie, also when the app is never reloaded', () =>
    withMail(async (t2, sent) => {
      await requestCode(t2.app, 'anna@example.com')
      const cookie = cookieHeader(await enter(t2.app, 'anna@example.com', sent[0]!.code))
      const get = (path: string) => t2.app.request(path, { headers: { cookie } })
      const start = Date.now()
      const day = 24 * 60 * 60_000
      expect((await get('/api/me')).headers.getSetCookie()).toEqual([]) // not with every request
      vi.useFakeTimers({ toFake: ['Date'], now: start })
      try {
        // Used every 300 days: far beyond the first year, each time with a fresh cookie.
        for (let i = 1; i <= 3; i++) {
          vi.setSystemTime(start + i * 300 * day)
          const res = await get('/api/customers')
          expect(res.status).toBe(200)
          expect(res.headers.getSetCookie().join()).toMatch(/session_token=.*Max-Age=31536000.*HttpOnly/i)
        }
        vi.setSystemTime(start + (900 + 366) * day)
        expect((await get('/api/me')).status).toBe(401)
      } finally {
        vi.useRealTimers()
      }
    }))

  it('an unknown address gets the same answer, no mail and no account; a failed mail is not reported either', () =>
    withMail(async (t2, sent) => {
      const known = await requestCode(t2.app, 'anna@example.com')
      const unknown = await requestCode(t2.app, 'fremd@example.com')
      expect([unknown.status, await unknown.text()]).toEqual([known.status, await known.text()])
      expect(sent).toHaveLength(1)
      expect((await enter(t2.app, 'fremd@example.com', sent[0]!.code)).status).toBe(400)
      await expect(issueLoginCode(t2.auth, 'fremd@example.com')).rejects.toThrow('keinen Benutzer')
    }))

  it('limits the codes per address, not only per IP address', () =>
    withMail(async (t2, sent) => {
      for (let i = 0; i < MAX_CODES_PER_HOUR; i++) expect((await requestCode(t2.app, 'anna@example.com')).status).toBe(200)
      const refused = await requestCode(t2.app, 'ANNA@example.com')
      expect([refused.status, await codeOf(refused)]).toEqual([429, 'TOO_MANY_CODES'])
      expect(sent).toHaveLength(MAX_CODES_PER_HOUR)
      expect((await requestCode(t2.app, 'fremd@example.com')).status).toBe(200)
    }))

  it('has no sign-up, no passwords and no other use of the codes', () =>
    withMail(async (t2, sent) => {
      const post = async (path: string, body: object) => (await t2.app.request(`/api/auth${path}`, json(body))).status
      const password = 'correct-horse-battery'
      expect(await post('/sign-up/email', { email: 'x@example.com', password, name: 'X', role: 'admin' })).toBeGreaterThanOrEqual(400)
      expect(await post('/sign-in/email', { email: 'anna@example.com', password })).toBeGreaterThanOrEqual(400)
      for (const path of ['/email-otp/request-password-reset', '/email-otp/check-verification-otp', '/request-password-reset'])
        expect(await post(path, { email: 'anna@example.com', type: 'sign-in', otp: '000000' })).toBe(404)
      for (const type of ['forget-password', 'email-verification']) expect((await requestCode(t2.app, 'anna@example.com', type)).status).toBe(400)
      expect(sent).toEqual([])
    }))

  it('production: says when no mail server is set up, and never uses the development code', async () => {
    const t2 = await createTestApp({ auth: { NODE_ENV: 'production', DEV_LOGIN_CODE: '123456' } })
    try {
      const res = await requestCode(t2.app, 'anna@example.com')
      expect([res.status, await codeOf(res)]).toEqual([503, 'MAIL_NOT_CONFIGURED'])
      await createUserAccount(t2.auth, { email: 'anna@example.com', name: 'Anna', role: 'user' })
      const codes = [await issueLoginCode(t2.auth, 'anna@example.com'), await issueLoginCode(t2.auth, 'anna@example.com')]
      expect(codes).not.toEqual(['123456', '123456'])
    } finally {
      await t2.close()
    }
  })

  it('sends the mail over SMTP, and never the login without encryption to another host', async () => {
    const lines: string[] = []
    const smtp = createServer((socket) => {
      let data = false
      socket.write('220 test ESMTP\r\n')
      socket.on('data', (chunk) => {
        for (const line of chunk.toString().split('\r\n').filter((l, i, all) => l || i < all.length - 1)) {
          lines.push(line)
          if (data) {
            if (line !== '.') continue
            data = false
            socket.write('250 OK\r\n')
          } else if (line === 'DATA') {
            data = true
            socket.write('354 go\r\n')
          } else if (line === 'QUIT') socket.end('221 bye\r\n')
          else socket.write('250 OK\r\n')
        }
      })
    })
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve))
    const { port } = smtp.address() as AddressInfo
    const config = { SMTP_PORT: port, SMTP_USER: undefined, SMTP_PASSWORD: undefined, SMTP_FROM: 'App <app@example.com>', BETTER_AUTH_URL: 'https://app.example.com' }
    try {
      await createLoginMailer({ ...config, SMTP_HOST: '127.0.0.1' })!('anna@example.com', '012345')
      expect(lines).toContain('RCPT TO:<anna@example.com>')
      expect(lines).toContain('Subject: Anmeldecode: 012345')
      expect(lines).toContain('012345')
      // Any other name than localhost needs STARTTLS, which this server does not offer.
      lines.length = 0
      await expect(createLoginMailer({ ...config, SMTP_HOST: '127.1' })!('anna@example.com', '012345')).rejects.toThrow()
      expect(lines.some((line) => line.startsWith('MAIL FROM') || line.includes('012345'))).toBe(false)
    } finally {
      smtp.close()
    }
  })

  it('the mail names the app and the code; no mailer without SMTP settings', () => {
    const mail = loginCodeMail('012345', 'https://app.example.com')
    expect(mail.subject).toBe('Anmeldecode: 012345')
    expect(mail.text).toContain('app.example.com')
    expect(mail.text).toContain('\n012345\n')
    const none = { SMTP_HOST: undefined, SMTP_PORT: 587, SMTP_USER: undefined, SMTP_PASSWORD: undefined, SMTP_FROM: undefined }
    expect(createLoginMailer({ ...none, BETTER_AUTH_URL: 'https://app.example.com' })).toBeNull()
  })
})

describe('user administration', () => {
  it('creates users with roles, rejects duplicates and invalid addresses, updates role and address', async () => {
    const t2 = await createTestApp()
    try {
      // first user of an installation
      expect(await createUserAccount(t2.auth, { email: 'a@example.com', name: 'A', role: 'user' })).toMatchObject({ role: 'admin' })
      const created = await createUserAccount(t2.auth, { email: 'Berta@Example.com', name: 'Berta', role: 'user' })
      expect(created).toMatchObject({ email: 'berta@example.com', role: 'user', created: true })
      await expect(createUserAccount(t2.auth, { email: 'berta@example.com', name: 'B', role: 'user' })).rejects.toThrow('bereits')
      await expect(createUserAccount(t2.auth, { email: 'c@example', name: 'C', role: 'user' })).rejects.toThrow('Ungültige E-Mail')
      const role = async (cookie: string) => ((await (await t2.app.request('/api/me', { headers: { cookie } })).json()) as { role?: string }).role
      const cookie = cookieHeader(await signInWithCode(t2, 'berta@example.com'))
      expect(await role(cookie)).toBe('user')
      expect(await updateUserAccount(t2.auth, { email: 'berta@example.com', role: 'admin' })).toMatchObject({ role: 'admin', created: false })
      expect(await role(cookie)).toBe('admin')

      await expect(updateUserAccount(t2.auth, { email: 'berta@example.com', newEmail: 'a@example.com' })).rejects.toThrow('bereits')
      expect(await updateUserAccount(t2.auth, { email: 'berta@example.com', newEmail: 'B.Neu@example.com' })).toMatchObject({ email: 'b.neu@example.com', role: 'admin' })
      expect(await role(cookie)).toBeUndefined() // signed out
      await expect(issueLoginCode(t2.auth, 'berta@example.com')).rejects.toThrow('keinen Benutzer')
      expect((await signInWithCode(t2, 'b.neu@example.com')).status).toBe(200)
    } finally {
      await t2.close()
    }
  })

  it('sign-out ends all sessions of the user only; deleting also voids the API keys, but never the last admin', async () => {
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

      await updateUserAccount(t2.auth, { email: 'berta@example.com', role: 'user' })
      expect(await status({ cookie })).toBe(200)
      await updateUserAccount(t2.auth, { email: 'berta@example.com', signOut: true })
      expect(await status({ cookie })).toBe(401)
      expect(await status({ cookie: other })).toBe(200)
      expect(await status({ 'x-api-key': key })).toBe(200)

      const again = cookieHeader(await signInWithCode(t2, 'berta@example.com'))
      await deleteUserAccount(t2.auth, 'berta@example.com')
      expect(await status({ cookie: again })).toBe(401)
      expect(await status({ 'x-api-key': key })).toBe(401)
      await expect(deleteUserAccount(t2.auth, 'andere@example.com')).rejects.toThrow('einzige Administrator')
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
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', DEV_LOGIN_CODE: '123456' })).toThrow(/DEV_LOGIN_CODE/)
    expect(() => loadEnv({ ...base, SMTP_HOST: 'mail.example.com' })).toThrow(/SMTP_FROM/)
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
