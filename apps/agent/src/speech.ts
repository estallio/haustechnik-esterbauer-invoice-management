// Spoken answers: POST /agent/speech { text } → audio/mpeg (Mistral Voxtral TTS, EU endpoint, German voice „Heidi“).
// The browser sends one sentence (or a few) at a time while the answer is still being written, so speaking starts after
// the first sentence. Text and audio are not stored or logged.
import type { AgentConfig } from './config.ts'

/** One request speaks a few sentences; the app splits longer answers. */
export const MAX_SPEECH_CHARS = 1000

export class SpeechError extends Error {
  readonly status: 502
  constructor() {
    super('Die Sprachausgabe ist gerade nicht erreichbar.')
    this.name = 'SpeechError'
    this.status = 502
  }
}

/** One call to Mistral's `/audio/speech`; returns MP3 bytes. Error bodies of the provider are never forwarded or logged. */
export async function speakWithMistral(text: string, config: AgentConfig, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  let response: Response
  try {
    response = await fetchImpl(`${config.mistralBaseUrl}/audio/speech`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.mistralApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: config.ttsModel, voice_id: config.ttsVoice, input: text, response_format: 'mp3' }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    console.error('[agent] speech: provider not reachable')
    throw new SpeechError()
  }
  if (!response.ok) {
    console.error('[agent] speech: provider status', response.status)
    throw new SpeechError()
  }
  const body = (await response.json().catch(() => null)) as { audio_data?: unknown } | null
  if (!body || typeof body.audio_data !== 'string' || body.audio_data === '') throw new SpeechError()
  return Buffer.from(body.audio_data, 'base64')
}
