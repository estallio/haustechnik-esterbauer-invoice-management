// Live speech-to-text client: words build up as partial text, `finish` sends `end` and resolves with the final text,
// a server error or a closed socket rejects (the hook then uploads the recording instead), cancel settles quietly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RealtimeTranscription } from './realtime'

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static last: FakeSocket
  readyState = FakeSocket.CONNECTING
  binaryType = ''
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  private listeners: (() => void)[] = []
  constructor(readonly url: string) {
    FakeSocket.last = this
  }
  addEventListener(_type: 'open', fn: () => void) {
    this.listeners.push(fn)
  }
  send(data: unknown) {
    this.sent.push(data)
  }
  close() {
    this.readyState = FakeSocket.CLOSED
    this.onclose?.()
  }
  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
    for (const fn of this.listeners.splice(0)) fn()
  }
  emit(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

beforeEach(() => vi.stubGlobal('WebSocket', FakeSocket))
afterEach(() => vi.unstubAllGlobals())

describe('RealtimeTranscription', () => {
  it('shows the words while speaking and returns the final text', async () => {
    const partial: string[] = []
    const live = new RealtimeTranscription((t) => partial.push(t), 'ws://test/agent/transcribe/realtime')
    const socket = FakeSocket.last
    const result = live.finish()
    await Promise.resolve()
    socket.open()
    expect(socket.sent).toContain(JSON.stringify({ type: 'end' }))
    socket.emit({ type: 'delta', text: 'Zwei' })
    socket.emit({ type: 'delta', text: ' Stück Viega' })
    socket.emit({ type: 'done', text: 'Zwei Stück Viega.' })
    await expect(result).resolves.toBe('Zwei Stück Viega.')
    expect(partial).toEqual(['Zwei', 'Zwei Stück Viega'])
  })

  it('fails on a server error or a closed socket, so the recording is uploaded instead', async () => {
    const live = new RealtimeTranscription(() => undefined, 'ws://test')
    FakeSocket.last.open()
    const result = live.finish()
    await Promise.resolve()
    FakeSocket.last.emit({ type: 'error', message: 'Die Spracherkennung ist gerade nicht erreichbar.' })
    await expect(result).rejects.toThrow(/nicht erreichbar/)
    expect(live.failed).toBe(true)

    const other = new RealtimeTranscription(() => undefined, 'ws://test')
    FakeSocket.last.close()
    expect(other.failed).toBe(true)
    await expect(other.finish()).rejects.toThrow()
  })

  it('settles quietly when cancelled', async () => {
    const live = new RealtimeTranscription(() => undefined, 'ws://test')
    FakeSocket.last.open()
    const result = live.finish()
    await Promise.resolve()
    live.cancel()
    await expect(result).resolves.toBe('')
    expect(live.failed).toBe(false)
  })
})
