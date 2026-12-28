import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionDeps } from './actions'
import { createAssistantChat } from './chat'
import { OPENAI_IDLE_MS, isHintEcho, transcriptionContext, useOpenAIConversation } from './openaiConversation'
import { pending, setActionDeps } from './pending'

describe('transcriptionContext', () => {
  const base = 'Installateur spricht mit seiner Rechnungs-App. Kunden: Maria Brenner, Bäckerei Huber GmbH.'

  it('ends with the assistant’s last words, so a short reply is heard as the answer to them', () => {
    const prompt = transcriptionContext(base, 'Welches soll ich öffnen,\n das neuere oder das vom 4.?')
    expect(prompt.startsWith(base)).toBe(true)
    expect(prompt.endsWith('Assistent: „Welches soll ich öffnen, das neuere oder das vom 4.?“\nInstallateur:')).toBe(true)
  })

  it('keeps only the end of a long answer and leaves the hint alone without one', () => {
    const long = `${'Blabla '.repeat(100)}Soll ich das so übernehmen?`
    const prompt = transcriptionContext(base, long)
    expect(prompt).toContain('…')
    expect(prompt).toContain('Soll ich das so übernehmen?“')
    expect(prompt.length).toBeLessThan(base.length + 340)
    expect(transcriptionContext(base, '  ')).toBe(base)
  })
})

describe('isHintEcho', () => {
  const hint =
    'Installateur (Sanitär, Heizung, Lüftung) spricht mit seiner Rechnungs-App: Angebote, Rechnungen, Positionen, Kunden. Marken: Viega, Geberit. Kunden: Bäckerei Huber GmbH, Gemeinde Altenberg bei Linz, Maria Brenner.'

  it('recognises the hint coming back as the transcript (also with other punctuation)', () => {
    expect(isHintEcho('Installateur, Sanitär, Heizung, Lüftung spricht mit seiner Rechnungs-App. Angebote, Rechnungen, Positionen, Kunden.', [hint])).toBe(true)
    expect(isHintEcho('Marken: Viega, Geberit. Kunden: Bäckerei Huber GmbH, Gemeinde Altenberg bei Linz', ['x', hint])).toBe(true)
  })

  it('keeps real replies, even a customer name said on its own', () => {
    expect(isHintEcho('Gemeinde Altenberg bei Linz', [hint])).toBe(false)
    expect(isHintEcho('Nein, lass das, wir machen das später mit den Angeboten von Maria Brenner.', [hint])).toBe(false)
    expect(isHintEcho('', [hint])).toBe(false)
  })
})

describe('conversation (fake WebRTC)', () => {
  const channel = { readyState: 'open', sent: [] as { type: string }[], send: (data: string) => void channel.sent.push(JSON.parse(data)), close() {} } as {
    readyState: string
    sent: { type: string }[]
    send(data: string): void
    close(): void
    onmessage?: (event: { data: string }) => void
    onopen?: () => void
  }
  let requests: { url: string; body: Record<string, unknown> }[] = []
  const event = (type: string, fields: object = {}) => act(async () => channel.onmessage!({ data: JSON.stringify({ type, ...fields }) }))
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  beforeEach(() => {
    vi.useFakeTimers()
    pending.clear()
    channel.sent = []
    requests = []
    vi.stubGlobal('AudioContext', class {
      createMediaStreamSource = () => ({ connect() {} })
      // silence
      createAnalyser = () => ({ fftSize: 1024, getByteTimeDomainData: (b: Uint8Array) => void b.fill(128) })
      close = async () => {}
    })
    vi.stubGlobal('Audio', class {})
    vi.stubGlobal('RTCPeerConnection', class {
      addTrack() {}
      createDataChannel = () => channel
      createOffer = async () => ({ sdp: 'offer' })
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() {}
    })
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) }, configurable: true })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url === 'https://openai.test/calls') return new Response('answer')
        requests.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> })
        if (url === '/agent/chat') return new Response('data: {"type":"start","messageId":"a9"}\n\ndata: {"type":"text-start","id":"t"}\n\ndata: {"type":"text-delta","id":"t","delta":"Ja."}\n\n')
        return Response.json({ clientSecret: 's', callsUrl: 'https://openai.test/calls' })
      }),
    )
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    setActionDeps(undefined)
  })

  async function talk() {
    const session = createAssistantChat()
    const hook = renderHook(() => useOpenAIConversation({ chat: session.chat, variant: 'full', onMessages: session.addedByVoice }))
    await act(async () => void (await hook.result.current.start()))
    await act(async () => channel.onopen!())
    expect(hook.result.current.phase).toBe('listening')
    await event('input_audio_buffer.committed', { item_id: 'i1' })
    await event('conversation.item.input_audio_transcription.completed', { item_id: 'i1', transcript: 'Lösch den Kunden Maier' })
    await event('response.created', { response: { id: 'r1' } })
    return { session, hook }
  }

  it('what was spoken reaches the server with the next typed message', async () => {
    const { session, hook } = await talk()
    await event('response.output_audio_transcript.delta', { response_id: 'r1', item_id: 'o1', delta: 'Welchen Maier?' })
    await event('response.done', { response: { id: 'r1' } })
    act(() => hook.result.current.stop())
    await act(async () => void (await session.chat.sendMessage({ text: 'Den in Linz' })))
    const chat = requests.find((r) => r.url === '/agent/chat')!.body
    expect(chat.history).toBe('Benutzer: Lösch den Kunden Maier\nAssistent: Welchen Maier?')
    expect(chat.threadId).not.toBe(session.chatId)
    expect(chat.messages).toHaveLength(1)
  })

  it('with a confirmation card open it listens, and ends after the idle time', async () => {
    setActionDeps({ api: { get: async () => ({ id: 'c1', name: 'Maier', customerNumber: null }), delete: vi.fn() } as unknown as ActionDeps['api'] } as ActionDeps)
    const { hook } = await talk()
    expect(hook.result.current.phase).toBe('thinking')
    await event('response.function_call_arguments.done', { response_id: 'r1', call_id: 'f1', name: 'delete_customer', arguments: '{"customerId":"c1"}' })
    await event('response.done', { response: { id: 'r1' } })
    expect(pending.get('f1')?.phase).toBe('ready')
    await wait(2000)
    expect(hook.result.current.phase).toBe('listening')
    await wait(OPENAI_IDLE_MS - 5000)
    expect(hook.result.current.phase).toBe('listening')
    await wait(6000)
    expect(hook.result.current.phase).toBe('off')
    expect(hook.result.current.notice).toContain('nichts gehört')
    // The card stays usable.
    expect(pending.get('f1')?.phase).toBe('ready')
  })

  it('undone actions stay noted when the session could not be started', async () => {
    const notes = vi.spyOn(pending, 'ackNotes')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'Nicht erreichbar.' }, { status: 502 })))
    const session = createAssistantChat()
    const hook = renderHook(() => useOpenAIConversation({ chat: session.chat, variant: 'full' }))
    await act(async () => void (await hook.result.current.start()))
    expect(hook.result.current.notice).toBe('Nicht erreichbar.')
    expect(notes).not.toHaveBeenCalled()
    notes.mockRestore()
  })
})
