// Read-aloud: markdown becomes plain sentences, streaming text is read sentence by sentence (never a half sentence,
// dates/amounts do not split), only new answers are read, questions too, and pieces play in order.
import { renderHook } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextSpeakable, speakable, speaker, useSpokenAnswers } from './speech'

describe('speakable', () => {
  it('strips markdown, ids and tables, and ends lines with a pause', () => {
    const md = '**Erledigt:** Angebot [2026-031](/belege/1) angelegt [id: d-1]\n\n- Zwei Bögen 15 mm\n- Montage → 3 h\n\n| a | b |\n|---|---|\n`code`'
    expect(speakable(md)).toBe('Erledigt: Angebot 2026-031 angelegt. Zwei Bögen 15 mm. Montage zu 3 h. code.')
  })
})

describe('nextSpeakable', () => {
  it('takes finished sentences only while streaming', () => {
    expect(nextSpeakable('Ich lege das Angebot an. Zwei Bö', 0, false)).toEqual({ piece: 'Ich lege das Angebot an.', end: 24 })
    expect(nextSpeakable('Ich lege das Angebot an. Zwei Bö', 24, false)).toEqual({ piece: '', end: 24 })
    expect(nextSpeakable('Ich lege das Angebot an. Zwei Bögen', 24, true)).toEqual({ piece: ' Zwei Bögen', end: 35 })
  })

  it('does not split dates and amounts', () => {
    expect(nextSpeakable('Am 12.11.2026 waren es 412,80 €', 0, false).piece).toBe('')
  })
})

describe('useSpokenAnswers', () => {
  let said: string[]
  beforeEach(() => {
    said = []
    vi.spyOn(speaker, 'say').mockImplementation((t: string) => void said.push(t))
  })
  afterEach(() => vi.restoreAllMocks())

  const assistant = (id: string, parts: unknown[]) => ({ id, role: 'assistant', parts }) as UIMessage

  it('reads only new answers, sentence by sentence, and questions', () => {
    const old = assistant('a0', [{ type: 'text', text: 'Alte Antwort.', state: 'done' }])
    const { rerender } = renderHook(({ messages }) => useSpokenAnswers('c1', messages, true), { initialProps: { messages: [old] } })
    expect(said).toEqual([])

    rerender({ messages: [old, assistant('a1', [{ type: 'text', text: 'Ich suche den Kunden. Mo', state: 'streaming' }])] })
    expect(said).toEqual(['Ich suche den Kunden.'])
    rerender({ messages: [old, assistant('a1', [{ type: 'text', text: 'Ich suche den Kunden. Moment', state: 'done' }])] })
    expect(said).toEqual(['Ich suche den Kunden.', 'Moment.'])

    const ask = { type: 'tool-ask_user', toolCallId: 't1', state: 'input-available', input: { question: 'Für welchen Kunden?', choices: ['Huber', 'Neuer Kunde'] } }
    rerender({ messages: [old, assistant('a1', [{ type: 'text', text: 'Ich suche den Kunden. Moment', state: 'done' }, ask])] })
    rerender({ messages: [old, assistant('a1', [{ type: 'text', text: 'Ich suche den Kunden. Moment', state: 'done' }, ask])] })
    expect(said.slice(2)).toEqual(['Für welchen Kunden? Huber, Neuer Kunde?'])
  })

  it('does not read the question card again when the answer just asked it', () => {
    const { rerender } = renderHook(({ messages }) => useSpokenAnswers('c1', messages, true), { initialProps: { messages: [] as UIMessage[] } })
    const ask = { type: 'tool-ask_user', toolCallId: 't1', state: 'input-available', input: { question: 'Für welchen Kunden soll das neue Angebot sein?', choices: ['Huber'] } }
    rerender({ messages: [assistant('a1', [{ type: 'text', text: 'Für welchen Kunden soll das Angebot sein?', state: 'done' }, ask])] })
    expect(said).toEqual(['Für welchen Kunden soll das Angebot sein?'])
  })

  it('reads nothing when switched off or after opening another chat', () => {
    const a = assistant('a1', [{ type: 'text', text: 'Hallo.', state: 'done' }])
    const { rerender } = renderHook(({ chat, messages, on }) => useSpokenAnswers(chat, messages, on), { initialProps: { chat: 'c1', messages: [] as UIMessage[], on: false } })
    rerender({ chat: 'c1', messages: [a], on: false })
    rerender({ chat: 'c2', messages: [a], on: true })
    rerender({ chat: 'c2', messages: [a], on: true })
    expect(said).toEqual([])
  })
})

describe('speaker', () => {
  it('plays pieces in order even when a later one arrives first', async () => {
    const played: number[] = []
    class FakeCtx {
      state = 'running'
      destination = {}
      decodeAudioData = async (data: ArrayBuffer) => ({ id: new Uint8Array(data)[0] })
      createBufferSource() {
        const node = {
          buffer: null as { id: number } | null,
          onended: null as null | (() => void),
          connect: () => undefined,
          stop: () => undefined,
          start: () => {
            played.push(node.buffer!.id)
            setTimeout(() => node.onended?.(), 0)
          },
        }
        return node
      }
      resume = async () => undefined
    }
    vi.stubGlobal('AudioContext', FakeCtx)
    const original = speaker.fetchImpl
    speaker.fetchImpl = (text) => new Promise((r) => setTimeout(() => r(new Uint8Array([Number(text)]).buffer), text === '1' ? 30 : 1))
    speaker.say('1')
    speaker.say('2')
    await new Promise((r) => setTimeout(r, 80))
    expect(played).toEqual([1, 2])
    speaker.fetchImpl = original
    vi.unstubAllGlobals()
  })
})
