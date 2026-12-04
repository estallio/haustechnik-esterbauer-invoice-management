// Spoken answers („Antworten vorlesen“): the assistant's text is read aloud sentence by sentence while it is still being
// written – each finished sentence goes to POST /agent/speech (Voxtral TTS, German voice) and plays in order; the next
// one is fetched while the current one plays. Questions (ask_user) are read too, unless the text just before already asked. Recording or sending stops it.
import { getToolName, isToolUIPart } from 'ai'
import type { UIMessage } from 'ai'
import { useEffect, useRef, useSyncExternalStore } from 'react'

// ---------- Setting (per browser) ----------

const SETTING_KEY = 'hte.assistant.speak'
const settingListeners = new Set<() => void>()
let speakSetting = (() => {
  try {
    return localStorage.getItem(SETTING_KEY) === '1'
  } catch {
    return false
  }
})()

export function setSpeakAnswers(value: boolean): void {
  speakSetting = value
  try {
    localStorage.setItem(SETTING_KEY, value ? '1' : '0')
  } catch {
    // storage unavailable: the choice only lasts for this page
  }
  if (value) speaker.unlock()
  else speaker.stop()
  for (const fn of settingListeners) fn()
}

export function useSpeakAnswers(): boolean {
  return useSyncExternalStore(
    (fn) => {
      settingListeners.add(fn)
      return () => settingListeners.delete(fn)
    },
    () => speakSetting,
  )
}

// ---------- Text for the ear ----------

/** Markdown → plain sentences: no markup, ids, code or tables; list items and lines end with a pause. */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[id: [^\]]*\]/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(#{1,6}\s+|>\s*|[-*•]\s+|\d+[.)]\s+)/, '')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((line) => line !== '' && !line.startsWith('|') && !/^[-=]{3,}$/.test(line))
    .map((line) => (/[.!?:;,…]$/.test(line) ? line : `${line}.`))
    .join(' ')
    .replace(/\s*→\s*/g, ' zu ')
    .trim()
}

/**
 * The next piece of `text` from `offset` that can be spoken now: up to the last finished sentence (or line), or – once
 * the text is complete – everything that is left.
 */
export function nextSpeakable(text: string, offset: number, complete: boolean): { piece: string; end: number } {
  if (offset >= text.length) return { piece: '', end: offset }
  if (complete) return { piece: text.slice(offset), end: text.length }
  const rest = text.slice(offset)
  // Sentence end (followed by a space or line break) or a line break; „12.11.2026“ or „412,80“ do not end a sentence.
  const re = /[.!?…:](?=\s)|\n/g
  let end = -1
  for (let m = re.exec(rest); m; m = re.exec(rest)) end = m.index + m[0].length
  if (end <= 0) return { piece: '', end: offset }
  return { piece: rest.slice(0, end), end: offset + end }
}

// ---------- Playback ----------

type SpeakState = { speaking: boolean }
const stateListeners = new Set<() => void>()
let state: SpeakState = { speaking: false }
const setState = (next: SpeakState) => {
  if (next.speaking === state.speaking) return
  state = next
  for (const fn of stateListeners) fn()
}

export function useSpeaking(): boolean {
  return useSyncExternalStore(
    (fn) => {
      stateListeners.add(fn)
      return () => stateListeners.delete(fn)
    },
    () => state.speaking,
  )
}

/** Fetches the audio of one piece; null = nothing to play (test mode, error). Replaceable in tests. */
export type FetchSpeech = (text: string, signal: AbortSignal) => Promise<ArrayBuffer | null>

const fetchSpeech: FetchSpeech = async (text, signal) => {
  const response = await fetch('/agent/speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ text }),
    signal,
  })
  if (response.status !== 200) return null
  return response.arrayBuffer()
}

const MAX_PIECE = 900

class Speaker {
  fetchImpl: FetchSpeech = fetchSpeech
  private ctx: AudioContext | null = null
  private queue: Promise<AudioBuffer | null>[] = []
  private source: AudioBufferSourceNode | null = null
  private abort = new AbortController()
  private running = false
  /** What the current (or last) read-out said – the conversation mode ignores it when the mic hears it back. */
  recentText = ''

  /** After `stop` the rest of that answer stays silent, until the next message (`unlock`). */
  private muted = false

  /** Called on a user gesture (send, toggle): browsers only allow sound after one. */
  unlock() {
    this.muted = false
    if (typeof AudioContext === 'undefined') return
    this.ctx ??= new AudioContext()
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {})
  }

  say(text: string) {
    const clean = text.trim()
    if (!clean || this.muted || typeof AudioContext === 'undefined') return
    this.ctx ??= new AudioContext()
    this.recentText = this.running ? `${this.recentText} ${clean}` : clean
    const signal = this.abort.signal
    // Fetch right away (the previous piece may still be playing), decode in order.
    for (let i = 0; i < clean.length; i += MAX_PIECE) {
      const piece = clean.slice(i, i + MAX_PIECE)
      const ctx = this.ctx
      this.queue.push(
        this.fetchImpl(piece, signal)
          .then((data) => (data && !signal.aborted ? ctx.decodeAudioData(data) : null))
          .catch(() => null),
      )
    }
    if (!this.running) void this.run(signal)
  }

  private async run(signal: AbortSignal) {
    this.running = true
    setState({ speaking: true })
    while (this.queue.length > 0 && !signal.aborted) {
      const buffer = await this.queue.shift()!
      if (!buffer || signal.aborted || !this.ctx) continue
      if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {})
      await new Promise<void>((resolve) => {
        const source = this.ctx!.createBufferSource()
        source.buffer = buffer
        source.connect(this.ctx!.destination)
        source.onended = () => resolve()
        signal.addEventListener('abort', () => resolve(), { once: true })
        this.source = source
        source.start()
      })
      this.source = null
    }
    if (!signal.aborted) {
      this.running = false
      setState({ speaking: false })
    }
  }

  stop() {
    this.muted = true
    this.abort.abort()
    this.abort = new AbortController()
    this.queue = []
    try {
      this.source?.stop()
    } catch {
      // already stopped
    }
    this.source = null
    this.running = false
    setState({ speaking: false })
  }
}

export const speaker = new Speaker()

// ---------- Which text to read ----------

/**
 * Reads new assistant text of the current chat while it streams in (when the setting is on). Messages that were there
 * before (a reopened chat, earlier turns, or text from before switching it on) are not read.
 */
export function useSpokenAnswers(chatId: string, messages: UIMessage[], enabled: boolean): void {
  const seen = useRef<{ chatId: string; ids: Set<string> } | null>(null)
  const progress = useRef(new Map<string, number>())

  useEffect(() => {
    if (!enabled) {
      seen.current = null
      return
    }
    if (!seen.current || seen.current.chatId !== chatId) {
      seen.current = { chatId, ids: new Set(messages.map((m) => m.id)) }
      progress.current.clear()
      return
    }
    for (const m of messages) {
      if (m.role !== 'assistant' || seen.current.ids.has(m.id)) continue
      m.parts.forEach((part, i) => {
        const key = `${m.id}:${i}`
        if (part.type === 'text') {
          const offset = progress.current.get(key) ?? 0
          const complete = (part as { state?: string }).state !== 'streaming'
          const { piece, end } = nextSpeakable(part.text, offset, complete)
          progress.current.set(key, end)
          if (piece) speaker.say(speakable(piece))
        } else if (isToolUIPart(part) && getToolName(part) === 'ask_user' && !progress.current.has(key)) {
          const { state: s, input } = part as { state: string; input?: { question?: string; choices?: string[] } }
          if (s === 'input-streaming' || !input?.question) return
          progress.current.set(key, 1)
          // The answer text right before the card often asks the same already – then the card is not read a second time.
          const before = m.parts
            .slice(0, i)
            .filter((p) => p.type === 'text')
            .map((p) => (p as { text: string }).text)
            .join(' ')
            .trim()
          if (before.endsWith('?')) return
          const choices = input.choices?.length ? ` ${input.choices.join(', ')}?` : ''
          speaker.say(speakable(input.question) + choices)
        }
      })
    }
  }, [chatId, messages, enabled])
}
