// Live speech-to-text relay: auth + origin check on the upgrade, audio relayed to the (fake) Voxtral endpoint as
// base64 appends after a German session.update, deltas/done back to the browser, provider errors never forwarded.
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { connect } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { MAX_REALTIME_BYTES, REALTIME_PATH, attachRealtime, realtimeUrl } from '../src/realtime.ts'
import { MOCK_TRANSCRIPT } from '../src/transcribe.ts'
import { auth, startFakeApi, testConfig } from './helpers.ts'
import type { FakeApi } from './helpers.ts'

let api: FakeApi
let upstream: WebSocketServer
let upstreamUrl: string
/** What the fake provider received (parsed JSON messages) per connection. */
const received: { type: string; [k: string]: unknown }[][] = []
let upstreamError = false

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return (server.address() as { port: number }).port
}

async function agent(options: { key?: boolean; upstream?: boolean } = {}) {
  const server = createServer((_req, res) => res.end())
  const config = { ...testConfig(api.url), mistralApiKey: options.key === false ? undefined : 'test-key' }
  attachRealtime(server, { config, upstreamUrl: options.upstream === false ? undefined : upstreamUrl })
  const port = await listen(server)
  return { url: `ws://127.0.0.1:${port}${REALTIME_PATH}`, close: () => new Promise<void>((r) => server.close(() => r())) }
}

/** Opens a socket like the browser, sends `frames` then `end`, collects everything until the server closes. */
function run(url: string, frames: Buffer[], headers: Record<string, string> = { ...auth, origin: new URL(url).origin.replace('ws:', 'http:') }) {
  return new Promise<{ messages: { type: string; text?: string; message?: string }[]; status?: number }>((resolve) => {
    const messages: { type: string; text?: string; message?: string }[] = []
    const ws = new WebSocket(url, { headers })
    ws.on('unexpected-response', (_req, res) => resolve({ messages, status: res.statusCode }))
    ws.on('open', () => {
      for (const f of frames) ws.send(f)
      ws.send(JSON.stringify({ type: 'end' }))
    })
    ws.on('message', (data) => messages.push(JSON.parse(data.toString()) as (typeof messages)[number]))
    ws.on('close', () => resolve({ messages }))
    ws.on('error', () => undefined)
  })
}

beforeAll(async () => {
  api = await startFakeApi()
  upstream = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((r) => upstream.once('listening', r))
  upstreamUrl = `ws://127.0.0.1:${(upstream.address() as { port: number }).port}/v1/audio/transcriptions/realtime`
  upstream.on('connection', (socket) => {
    const log: { type: string; [k: string]: unknown }[] = []
    received.push(log)
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as { type: string }
      log.push(message)
      if (message.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }))
      if (message.type === 'input_audio.append' && log.length === 2 && (log[0]!.session as { turn_detection?: unknown }).turn_detection) {
        socket.send(JSON.stringify({ type: 'turn.start', time_s: 0 }))
      }
      if (message.type === 'input_audio.append' && upstreamError) {
        socket.send(JSON.stringify({ type: 'error', error: { message: 'internal detail sk-123', code: 3000 } }))
      }
      if (message.type === 'input_audio.end') {
        socket.send(JSON.stringify({ type: 'transcription.text.delta', text: 'Zwei Stück' }))
        socket.send(JSON.stringify({ type: 'transcription.text.delta', text: ' Viega' }))
        socket.send(JSON.stringify({ type: 'transcription.done', text: 'Zwei Stück Viega' }))
      }
    })
  })
})

afterAll(async () => {
  await new Promise((r) => upstream.close(r))
  await api.close()
})

describe('realtime transcription', () => {
  it('builds the provider URL from the EU base URL', () => {
    expect(realtimeUrl({ ...testConfig('x'), mistralBaseUrl: 'https://api.eu.mistral.ai/v1' })).toBe(
      'wss://api.eu.mistral.ai/v1/audio/transcriptions/realtime?model=voxtral-realtime-test',
    )
  })

  it('rejects without a session and from a foreign origin', async () => {
    const a = await agent()
    expect((await run(a.url, [], { origin: new URL(a.url).origin.replace('ws:', 'http:') })).status).toBe(401)
    expect((await run(a.url, [], { ...auth, origin: 'https://evil.example' })).status).toBe(403)
    await a.close()
  })

  it('relays audio and returns the text word by word', async () => {
    const a = await agent()
    const before = received.length
    const result = await run(a.url, [Buffer.alloc(3200, 1), Buffer.alloc(3200, 2)])
    expect(result.messages).toEqual([
      { type: 'ready' },
      { type: 'delta', text: 'Zwei Stück' },
      { type: 'delta', text: ' Viega' },
      { type: 'done', text: 'Zwei Stück Viega' },
    ])
    const log = received[before]!
    expect(log[0]).toMatchObject({ type: 'session.update', session: { language: 'de', audio_format: { encoding: 'pcm_s16le', sample_rate: 16000 } } })
    expect((log[0]!.session as { context_bias: string[] }).context_bias).toContain('Viega')
    expect(log.filter((m) => m.type === 'input_audio.append')).toHaveLength(2)
    expect(log.at(-1)).toEqual({ type: 'input_audio.end' })
    await a.close()
  })

  it('turns on end-of-turn detection on request and forwards the turn events', async () => {
    const a = await agent()
    const before = received.length
    const plain = await run(a.url, [Buffer.alloc(3200)])
    expect(plain.messages.some((m) => m.type === 'turn')).toBe(false)
    expect(received[before]![0]!.session).not.toHaveProperty('turn_detection')
    const result = await run(`${a.url}?turns=1`, [Buffer.alloc(3200)])
    expect(received[before + 1]![0]!.session).toMatchObject({ turn_detection: { min_silence_ms: 500 } })
    expect(result.messages).toContainEqual({ type: 'turn', event: 'start' })
    await a.close()
  })

  it('does not forward provider error details', async () => {
    const a = await agent()
    upstreamError = true
    const result = await run(a.url, [Buffer.alloc(3200)])
    upstreamError = false
    const error = result.messages.find((m) => m.type === 'error')
    expect(error?.message).toMatch(/nicht erreichbar/)
    expect(JSON.stringify(result.messages)).not.toContain('sk-123')
    await a.close()
  })

  it('stops a recording that is too long', async () => {
    const a = await agent()
    const frame = Buffer.alloc(64 * 1024)
    const frames = Array.from({ length: Math.ceil(MAX_REALTIME_BYTES / frame.length) + 1 }, () => frame)
    const result = await run(a.url, frames)
    expect(result.messages.find((m) => m.type === 'error')?.message).toMatch(/zu lang/)
    await a.close()
  })

  it('answers with the fixed sentence without a key (test mode)', async () => {
    const a = await agent({ key: false, upstream: false })
    const result = await run(a.url, [Buffer.alloc(3200)])
    expect(result.messages.at(-1)).toEqual({ type: 'done', text: MOCK_TRANSCRIPT })
    expect(result.messages.filter((m) => m.type === 'delta').map((m) => m.text).join('')).toBe(MOCK_TRANSCRIPT)
    await a.close()
  })

  it('survives a connection reset during the sign-in check and an oversized frame', async () => {
    const a = await agent()
    const { port } = new URL(a.url.replace('ws:', 'http:'))
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((resolve) => {
        const socket = connect(Number(port), '127.0.0.1', () => {
          socket.write(`GET ${REALTIME_PATH} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: ${auth.cookie}\r\n\r\n`, () => {
            socket.resetAndDestroy()
            resolve()
          })
        })
        socket.on('error', () => undefined)
      })
    }
    await run(a.url, [Buffer.alloc(80 * 1024)])
    // Still serving: a normal recording works afterwards (an uncaught error would fail the test run).
    const { messages } = await run(a.url, [Buffer.alloc(3200)])
    expect(messages.at(-1)).toEqual({ type: 'done', text: 'Zwei Stück Viega' })
    await a.close()
  })
})
