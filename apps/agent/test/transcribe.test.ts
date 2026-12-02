import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.ts'
import { MOCK_TRANSCRIPT } from '../src/transcribe.ts'
import { scriptedModel } from '../src/scripted-model.ts'
import { auth, startFakeApi, testConfig } from './helpers.ts'
import type { FakeApi } from './helpers.ts'

let api: FakeApi
beforeAll(async () => {
  api = await startFakeApi()
})
afterAll(async () => {
  await api.close()
})

const model = () => scriptedModel(() => ({ text: 'x' }))

function request(parts: { audio?: Blob | string; duration?: string; type?: string }, headers: Record<string, string> = auth) {
  const form = new FormData()
  if (parts.audio !== undefined) form.append('audio', typeof parts.audio === 'string' ? parts.audio : new File([parts.audio], 'a.webm', { type: parts.type ?? parts.audio.type }))
  if (parts.duration) form.append('duration', parts.duration)
  return new Request('http://agent/agent/transcribe', { method: 'POST', headers, body: form })
}
const webm = (size = 2000) => new Blob([new Uint8Array(size)], { type: 'audio/webm;codecs=opus' })

describe('POST /agent/transcribe', () => {
  it('needs a session (401) and does not call the provider', async () => {
    const mistralFetch = vi.fn()
    const app = await createApp({ config: { ...testConfig(api.url), mistralApiKey: 'k' }, model: model(), mistralFetch: mistralFetch as never })
    expect((await app.fetch(request({ audio: webm() }, {}))).status).toBe(401)
    expect((await app.fetch(request({ audio: webm() }, { cookie: 'hte.session=forged' }))).status).toBe(401)
    expect(mistralFetch).not.toHaveBeenCalled()
  })

  it('mock mode (no key) returns the fixed sample text', async () => {
    const app = await createApp({ config: testConfig(api.url), model: model() })
    const res = await app.fetch(request({ audio: webm(), duration: '5' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ text: MOCK_TRANSCRIPT, mock: true })
  })

  it('forwards to Mistral with model, German, domain bias and the key; returns { text }', async () => {
    const calls: { url: string; auth: string | null; form: FormData }[] = []
    const mistralFetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get('authorization'), form: init.body as FormData })
      return Response.json({ text: '  Zwei Pressfitting Bögen  ' })
    })
    const app = await createApp({ config: { ...testConfig(api.url), mistralApiKey: 'secret-key', mistralBaseUrl: 'https://api.eu.mistral.ai/v1' }, model: model(), mistralFetch: mistralFetch as never })
    const res = await app.fetch(request({ audio: webm(), duration: '12.4' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ text: 'Zwei Pressfitting Bögen' })
    const [call] = calls
    expect(call!.url).toBe('https://api.eu.mistral.ai/v1/audio/transcriptions')
    expect(call!.auth).toBe('Bearer secret-key')
    expect(call!.form.get('model')).toBe('voxtral-test')
    expect(call!.form.get('language')).toBe('de')
    expect(call!.form.getAll('context_bias')).toContain('Pressfitting')
    expect(call!.form.getAll('context_bias').length).toBeLessThanOrEqual(100)
    expect((call!.form.get('file') as File).name).toBe('aufnahme.webm')
  })

  it('accepts mp4/aac (Safari) and wav', async () => {
    const mistralFetch = vi.fn(async () => Response.json({ text: 'ok' }))
    const app = await createApp({ config: { ...testConfig(api.url), mistralApiKey: 'k' }, model: model(), mistralFetch: mistralFetch as never })
    for (const type of ['audio/mp4', 'audio/x-wav', 'audio/webm']) {
      expect((await app.fetch(request({ audio: new Blob([new Uint8Array(100)], { type }) }))).status).toBe(200)
    }
  })

  it('rejects bad input with German messages', async () => {
    const app = await createApp({ config: testConfig(api.url), model: model() })
    const cases: [Request, number, RegExp][] = [
      [request({}), 400, /Keine Aufnahme/],
      [request({ audio: 'kein file' }), 400, /Keine Aufnahme/],
      [request({ audio: new Blob([], { type: 'audio/webm' }), type: 'audio/webm' }), 400, /leer/],
      [request({ audio: new Blob([new Uint8Array(10)], { type: 'application/pdf' }) }), 415, /Audioformat/],
      [request({ audio: webm(), duration: '300' }), 413, /zu lang/],
      [request({ audio: webm(26 * 1024 * 1024) }), 413, /zu groß/],
    ]
    for (const [req, status, message] of cases) {
      const res = await app.fetch(req)
      expect(res.status).toBe(status)
      expect(((await res.json()) as { message: string }).message).toMatch(message)
    }
  })

  it('maps provider failures to 502 without leaking the provider text', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const mistralFetch = vi.fn(async () => new Response('Invalid key sk-leak', { status: 401 }))
    const app = await createApp({ config: { ...testConfig(api.url), mistralApiKey: 'k' }, model: model(), mistralFetch: mistralFetch as never })
    const res = await app.fetch(request({ audio: webm() }))
    expect(res.status).toBe(502)
    const body = await res.text()
    expect(body).toMatch(/Spracherkennung/)
    expect(body).not.toContain('sk-leak')
    expect(log.mock.calls.flat().join(' ')).not.toContain('sk-leak')
    log.mockRestore()
  })
})
