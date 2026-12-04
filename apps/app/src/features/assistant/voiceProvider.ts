// Who runs the conversation mode („Gespräch“): Mistral (Voxtral + DeepSeek + Voxtral TTS, the default) or – for
// comparison – OpenAI Realtime (speech-to-speech). OpenAI is offered only when the agent server has a key for it
// (GET /agent/info → voice.openai). The choice is kept per browser.
import { useEffect, useState, useSyncExternalStore } from 'react'

export type VoiceProvider = 'mistral' | 'openai' | 'openai-mini'
export const VOICE_PROVIDERS: { id: VoiceProvider; label: string }[] = [
  { id: 'mistral', label: 'Mistral' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'openai-mini', label: 'OpenAI mini' },
]

const KEY = 'hte.assistant.voiceProvider'
const listeners = new Set<() => void>()
let current: VoiceProvider = (() => {
  try {
    const stored = localStorage.getItem(KEY)
    return VOICE_PROVIDERS.some((p) => p.id === stored) ? (stored as VoiceProvider) : 'mistral'
  } catch {
    return 'mistral'
  }
})()

export function setVoiceProvider(value: VoiceProvider): void {
  current = value
  try {
    localStorage.setItem(KEY, value)
  } catch {
    // storage unavailable: the choice only lasts for this page
  }
  for (const fn of listeners) fn()
}

export function useVoiceProviderSetting(): VoiceProvider {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => current,
  )
}

let openaiAvailable: Promise<boolean> | null = null
/** Whether the agent server can start OpenAI sessions (asked once per page load). */
export function useOpenAIAvailable(): boolean {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let alive = true
    openaiAvailable ??= fetch('/agent/info', { credentials: 'include' })
      .then((r) => (r.ok ? (r.json() as Promise<{ voice?: { openai?: boolean } }>) : null))
      .then((info) => !!info?.voice?.openai)
      .catch(() => false)
    void openaiAvailable.then((value) => alive && setAvailable(value))
    return () => {
      alive = false
    }
  }, [])
  return available
}

/** The provider actually used: OpenAI only while it is available. */
export function useVoiceProvider(): { provider: VoiceProvider; openaiAvailable: boolean } {
  const setting = useVoiceProviderSetting()
  const openai = useOpenAIAvailable()
  return { provider: openai ? setting : 'mistral', openaiAvailable: openai }
}
