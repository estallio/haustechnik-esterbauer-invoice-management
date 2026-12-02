// Speech-to-text: POST /agent/transcribe forwards one short recording to Mistral Voxtral and returns the text.
// The audio lives only in memory for the duration of the request: never written to disk, never logged.
import type { AgentConfig } from './config.ts'

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024
/** The panel stops recording at 2 minutes; a little slack for the client's clock. */
export const MAX_AUDIO_SECONDS = 125

/** Container types the browsers' MediaRecorder produces (Chromium/Firefox: webm/ogg opus, Safari/WKWebView: mp4 aac) plus wav. */
const ALLOWED_TYPES = new Set([
  'audio/webm',
  'video/webm',
  'audio/ogg',
  'audio/mp4',
  'video/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
])

/** Domain vocabulary as `context_bias` (up to 100 terms; Mistral says it is tuned for English, German is experimental). */
export const DOMAIN_TERMS = [
  'Pressfitting', 'Vorlauf', 'Rücklauf', 'Geberit', 'Viega', 'Wärmepumpe', 'Pufferspeicher', 'Heizkörper', 'Thermostat', 'Brennwerttherme',
  'Fußbodenheizung', 'Speicher', 'Mischer', 'Absperrventil', 'Kugelhahn', 'Druckprobe', 'Wartung', 'Notdienst', 'Badsanierung', 'Steigleitung',
  'Rechnung', 'Angebot', 'Anzahlung', 'Teilrechnung', 'Schlussrechnung', 'Lieferant', 'Regiestunden', 'Esterbauer', 'Netto', 'Brutto', 'Mehrwertsteuer',
]

/** Fixed text of the mock mode (no MISTRAL_API_KEY): matches a sentence the scripted dev model understands. */
export const MOCK_TRANSCRIPT = 'Zeig mir die offenen Rechnungen von Huber'

export type TranscribeErrorCode = 'no_audio' | 'unsupported_type' | 'too_large' | 'too_long' | 'upstream'

const MESSAGES: Record<TranscribeErrorCode, { status: 400 | 413 | 415 | 502; message: string }> = {
  no_audio: { status: 400, message: 'Keine Aufnahme empfangen oder die Aufnahme ist leer.' },
  unsupported_type: { status: 415, message: 'Dieses Audioformat wird nicht unterstützt (erlaubt: WebM, MP4/AAC, WAV).' },
  too_large: { status: 413, message: 'Die Aufnahme ist zu groß (höchstens 25 MB).' },
  too_long: { status: 413, message: 'Die Aufnahme ist zu lang (höchstens 2 Minuten).' },
  upstream: { status: 502, message: 'Die Spracherkennung ist gerade nicht erreichbar. Bitte versuche es noch einmal oder tippe den Text.' },
}

export class TranscribeError extends Error {
  readonly code: TranscribeErrorCode
  readonly status: 400 | 413 | 415 | 502
  constructor(code: TranscribeErrorCode) {
    super(MESSAGES[code].message)
    this.name = 'TranscribeError'
    this.code = code
    this.status = MESSAGES[code].status
  }
}

const baseType = (type: string) => type.split(';')[0]!.trim().toLowerCase()

/** Validates the multipart field set; throws TranscribeError. `duration` (seconds) is the client's own measurement. */
export function validateAudio(audio: unknown, duration: unknown): File {
  if (!(audio instanceof File) || audio.size === 0) throw new TranscribeError('no_audio')
  if (audio.size > MAX_AUDIO_BYTES) throw new TranscribeError('too_large')
  if (!ALLOWED_TYPES.has(baseType(audio.type))) throw new TranscribeError('unsupported_type')
  const seconds = typeof duration === 'string' ? Number(duration) : NaN
  if (Number.isFinite(seconds) && seconds > MAX_AUDIO_SECONDS) throw new TranscribeError('too_long')
  return audio
}

const extensionFor = (type: string) => {
  const t = baseType(type)
  if (t.includes('webm')) return 'webm'
  if (t.includes('ogg')) return 'ogg'
  if (t.includes('wav') || t.includes('wave')) return 'wav'
  if (t.includes('mpeg') || t.includes('mp3')) return 'mp3'
  if (t.includes('aac')) return 'aac'
  return 'm4a'
}

/** One call to Mistral's `/audio/transcriptions` (Voxtral). Error bodies of the provider are never forwarded or logged. */
export async function transcribeWithMistral(audio: File, config: AgentConfig, fetchImpl: typeof fetch = fetch): Promise<string> {
  const form = new FormData()
  form.append('file', audio, `aufnahme.${extensionFor(audio.type)}`)
  form.append('model', config.transcribeModel)
  form.append('language', 'de')
  for (const term of DOMAIN_TERMS) form.append('context_bias', term)
  let response: Response
  try {
    response = await fetchImpl(`${config.mistralBaseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.mistralApiKey}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    })
  } catch {
    console.error('[agent] transcription: provider not reachable')
    throw new TranscribeError('upstream')
  }
  if (!response.ok) {
    console.error('[agent] transcription: provider status', response.status)
    throw new TranscribeError('upstream')
  }
  const body = (await response.json().catch(() => null)) as { text?: unknown } | null
  if (!body || typeof body.text !== 'string') throw new TranscribeError('upstream')
  return body.text.trim()
}
