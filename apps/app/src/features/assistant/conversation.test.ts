// Conversation mode: echo of the read-out is not taken as the user's words, the loop sends a finished turn and listens
// again once the answer is done, „Gespräch beenden“ and 30 s of silence end it, „Einen Moment.“ covers a slow model.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sessions: FakeSession[] = []
class FakeSession {
  failed = false
  current = ''
  cancelled = false
  constructor(
    readonly onPartial: (text: string) => void,
    _url: unknown,
    readonly options: { onTurn?: (event: string) => void },
  ) {
    sessions.push(this)
  }
  push() {}
  cancel() {
    this.cancelled = true
  }
  hear(text: string) {
    this.current = text
    this.onPartial(text)
  }
}
vi.mock('./realtime', () => ({
  isRealtimeSupported: () => true,
  RealtimeTranscription: FakeSession,
  MicCapture: class {
    analyser = null
    async start() {}
    listen() {}
    stop() {}
  },
}))

const { FILLER_MS, IDLE_MS, isEndPhrase, ownWords, useConversation, withoutEcho } = await import('./conversation')
const { speaker } = await import('./speech')

describe('echo filter', () => {
  const spoken = 'Es sind 3 offene Rechnungen mit zusammen 20.088,09 € brutto.'
  it('counts only words the read-out did not say', () => {
    expect(ownWords('es sind drei offene Rechnungen', spoken)).toBe(1)
    expect(ownWords('Stopp, sag mir lieber die Kunden', spoken)).toBe(6)
  })
  it('drops the leading echo from what was heard', () => {
    expect(withoutEcho('offene Rechnungen Stopp, wie viele Kunden?', spoken)).toBe('Stopp, wie viele Kunden?')
    expect(withoutEcho('Wie viele Kunden?', '')).toBe('Wie viele Kunden?')
  })
  it('knows the end phrases', () => {
    expect(isEndPhrase('Gespräch beenden.')).toBe(true)
    expect(isEndPhrase('Danke, das war’s')).toBe(true)
    expect(isEndPhrase('Danke, das wars')).toBe(true)
    expect(isEndPhrase('Beende das Angebot')).toBe(false)
  })
})

describe('useConversation', () => {
  let said: string[]
  beforeEach(() => {
    vi.useFakeTimers()
    sessions.length = 0
    said = []
    vi.spyOn(speaker, 'say').mockImplementation((t: string) => void said.push(t))
    vi.spyOn(speaker, 'stop').mockImplementation(() => undefined)
    vi.spyOn(speaker, 'unlock').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const setup = () => {
    const onSend = vi.fn()
    const hook = renderHook(({ working, speaking }) => useConversation({ onSend, working, speaking }), { initialProps: { working: false, speaking: false } })
    return { onSend, hook }
  }

  it('sends a finished turn, waits for the answer, then listens again', async () => {
    const { onSend, hook } = setup()
    await act(() => hook.result.current.start())
    expect(hook.result.current.phase).toBe('listening')
    act(() => {
      sessions[0]!.options.onTurn!('start')
      sessions[0]!.hear('Wie viele Kunden haben wir?')
    })
    expect(hook.result.current.partial).toBe('Wie viele Kunden haben wir?')
    act(() => {
      sessions[0]!.options.onTurn!('end')
      vi.advanceTimersByTime(400)
    })
    expect(onSend).toHaveBeenCalledWith('Wie viele Kunden haben wir?')
    expect(hook.result.current.phase).toBe('thinking')
    expect(sessions[0]!.cancelled).toBe(true)

    hook.rerender({ working: true, speaking: false })
    hook.rerender({ working: true, speaking: true })
    expect(hook.result.current.phase).toBe('speaking')
    expect(sessions).toHaveLength(2) // listens along for interrupting
    hook.rerender({ working: false, speaking: false })
    act(() => void vi.advanceTimersByTime(500))
    expect(hook.result.current.phase).toBe('listening')
  })

  it('says „Einen Moment.“ once when the model is slow', async () => {
    const { hook } = setup()
    await act(() => hook.result.current.start())
    act(() => {
      sessions[0]!.hear('Zeig mir die offenen Rechnungen')
      sessions[0]!.options.onTurn!('end')
      vi.advanceTimersByTime(400)
    })
    hook.rerender({ working: true, speaking: false })
    act(() => void vi.advanceTimersByTime(FILLER_MS))
    expect(said).toEqual(['Einen Moment.'])
    hook.rerender({ working: true, speaking: true })
    hook.rerender({ working: true, speaking: false })
    act(() => void vi.advanceTimersByTime(FILLER_MS * 2))
    expect(said).toEqual(['Einen Moment.'])
  })

  it('ends on „Gespräch beenden“ and after 30 s of silence', async () => {
    const { onSend, hook } = setup()
    await act(() => hook.result.current.start())
    act(() => {
      sessions[0]!.hear('Gespräch beenden.')
      sessions[0]!.options.onTurn!('end')
      vi.advanceTimersByTime(400)
    })
    expect(onSend).not.toHaveBeenCalled()
    expect(hook.result.current.phase).toBe('off')

    await act(() => hook.result.current.start())
    act(() => void vi.advanceTimersByTime(IDLE_MS))
    expect(hook.result.current.phase).toBe('off')
    expect(hook.result.current.notice).toMatch(/30 Sekunden/)
  })

  it('does not end while the user is still talking', async () => {
    const { hook } = setup()
    await act(() => hook.result.current.start())
    act(() => {
      sessions[0]!.options.onTurn!('start')
      vi.advanceTimersByTime(IDLE_MS - 1000)
      sessions[0]!.hear('Ich brauche ein Angebot für die Badsanierung')
      vi.advanceTimersByTime(IDLE_MS - 1000)
      sessions[0]!.hear('Ich brauche ein Angebot für die Badsanierung bei Maria Brenner')
      vi.advanceTimersByTime(IDLE_MS - 1000)
    })
    expect(hook.result.current.phase).toBe('listening')
    act(() => void vi.advanceTimersByTime(1000))
    expect(hook.result.current.phase).toBe('off')
  })
})
