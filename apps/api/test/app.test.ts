import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cookieHeader, createTestApp, json, TEST_ORIGIN } from './helpers.ts'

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
    expect(await res.json()).toMatchObject({ error: 'http_error' })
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
    expect(await me.json()).toMatchObject({ email: creds.email, name: 'Anna' })
  })

  it('rejects a wrong password', async () => {
    const res = await t.app.request(
      '/api/auth/sign-in/email',
      json({ email: creds.email, password: 'wrong-password-123' }),
    )
    expect(res.status).toBe(401)
  })
})

describe('auth with sign-up disabled', () => {
  it('blocks public sign-up', async () => {
    const closed = await createTestApp({ signUpEnabled: false })
    const res = await closed.app.request(
      '/api/auth/sign-up/email',
      json({ email: 'x@example.com', password: 'correct-horse-battery', name: 'X' }),
    )
    expect(res.status).toBeGreaterThanOrEqual(400)
    await closed.close()
  })
})
