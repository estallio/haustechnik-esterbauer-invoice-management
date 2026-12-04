// POST /agent/speech: session required, text limits, German voice + MP3 at the provider, provider errors not forwarded,
// silent (204) without a key.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.ts'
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
const request = (body: unknown, headers: Record<string, string> = auth) =>
  new Request('http://agent/agent/speech', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

describe('POST /agent/speech', () => {
  it('needs a session and a sensible text', async () => {
    const mistralFetch = vi.fn()
    const app = await createApp({ config: { ...testConfig(api.url), mistralApiKey: 'k' }, model: model(), mistralFetch: mistralFetch as never })
    expect((await app.fetch(request({ text: 'Hallo' }, {}))).status).toBe(401)
    expect((await app.fetch(request({ text: '  ' }))).status).toBe(400)
    expect((await app.fetch(request({ text: 'x'.repeat(1001) }))).status).toBe(400)
    expect(mistralFetch).not.toHaveBeenCalled()
  })

  it('returns MP3 from the German voice', async () => {
    const mp3 = Buffer.from('ID3-fake-mp3')
    const mistralFetch = vi.fn(async () => Response.json({ audio_data: mp3.toString('base64') }))
    const app = await createApp({ config: { ...testConfig(api.url), mistralApiKey: 'k' }, model: model(), mistralFetch: mistralFetch as never })
    const response = await app.fetch(request({ text: 'Erledigt. Passt das so?' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('audio/mpeg')
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('ID3-fake-mp3')
    const [url, init] = mistralFetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://invalid/audio/speech')
    expect(JSON.parse(String(init.body))).toEqual({ model: 'voxtral-tts-test', voice_id: 'voice-test', input: 'Erledigt. Passt das so?', response_format: 'mp3' })
  })

  it('does not forward provider errors', async () => {
    const mistralFetch = vi.fn(async () => new Response('{"message":"internal sk-123"}', { status: 500 }))
    const app = await createApp({ config: { ...testConfig(api.url), mistralApiKey: 'k' }, model: model(), mistralFetch: mistralFetch as never })
    const response = await app.fetch(request({ text: 'Hallo' }))
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('sk-123')
  })

  it('stays silent without a key (test mode)', async () => {
    const app = await createApp({ config: testConfig(api.url), model: model() })
    expect((await app.fetch(request({ text: 'Hallo' }))).status).toBe(204)
  })
})
