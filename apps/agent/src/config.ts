// Environment configuration of the agent server. Secrets (MISTRAL_API_KEY) are only read here and never logged.
export type ReasoningEffort = 'none' | 'low' | 'high'

export interface AgentConfig {
  port: number
  /** Internal URL of the API (REST `/api/me` + MCP `/mcp`). */
  apiUrl: string
  /** Mistral La Plateforme key; without it the server runs with the scripted mock model. */
  mistralApiKey: string | undefined
  mistralBaseUrl: string
  /** Model id on La Plateforme: DeepSeek V4.1 Flash hosted by Mistral (alternative: `mistral-5-flash`). */
  model: string
  reasoningEffort: ReasoningEffort
  /** Speech-to-text model on La Plateforme (Voxtral Small Transcribe 3.1: twice as fast as 3.0 and hears „Viega“ without a word list). */
  transcribeModel: string
  /** Live speech-to-text while speaking (WebSocket): Voxtral Mini Transcribe Realtime 3.1. */
  realtimeModel: string
  /** Spoken answers: Voxtral TTS model and preset voice (`voice_481` „Heidi“, the German preset). */
  ttsModel: string
  ttsVoice: string
  /** Comparison for the conversation mode: OpenAI Realtime (speech-to-speech). Without a key the option is hidden. */
  openaiApiKey: string | undefined
  openaiBaseUrl: string
  openaiRealtimeModel: string
  openaiRealtimeMiniModel: string
  openaiVoice: string
  /** Transcription of the user's speech shown in the chat (OpenAI conversation). */
  openaiTranscribeModel: string
  /** Postgres for threads (Mastra storage, schema `mastra`); empty = in memory (lost on restart). */
  databaseUrl: string | undefined
  /** Origins allowed for CORS (empty = same origin only, the normal case behind the reverse proxy). */
  allowedOrigins: string[]
  maxSteps: number
  /** Upper limit of one chat request (all model steps), ms. */
  requestTimeoutMs: number
}

/**
 * DeepSeek V4.1 Flash, hosted by Mistral in the EU. Compared with Mistral 5 Flash on 28.12.2026 (assistant eval, 42 cases,
 * same load): 41 vs. 39 passed, 123 s vs. 211 s for the whole run – Mistral 5 always reasons and asks back more often.
 * (docs.mistral.ai/models/deepseek-v4-flash-1017: API id `deepseek-v4-1-flash-1017`)
 */
export const DEFAULT_MODEL = 'deepseek-v4-1-flash-1017'
// EU endpoint (data stays in the EU, the model is EU-hosted). Override with MISTRAL_BASE_URL.
export const DEFAULT_MISTRAL_BASE_URL = 'https://api.eu.mistral.ai/v1'

export const DEFAULT_TRANSCRIBE_MODEL = 'voxtral-small-transcribe-3-1'
export const DEFAULT_REALTIME_MODEL = 'voxtral-mini-transcribe-realtime-3-1'
export const DEFAULT_TTS_MODEL = 'voxtral-mini-tts-3-1'
export const DEFAULT_TTS_VOICE = 'voice_481'
export const DEFAULT_OPENAI_REALTIME_MODEL = 'gpt-realtime-2.1'
export const DEFAULT_OPENAI_REALTIME_MINI_MODEL = 'gpt-realtime-2.1-mini'

const efforts: readonly string[] = ['none', 'low', 'high']

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  const effort = env.AGENT_REASONING_EFFORT?.trim() || 'none'
  if (!efforts.includes(effort)) throw new Error(`AGENT_REASONING_EFFORT must be one of ${efforts.join(', ')} (got "${effort}")`)
  return {
    port: Number(env.AGENT_PORT || env.PORT || 3302),
    apiUrl: (env.API_INTERNAL_URL || 'http://localhost:3300').replace(/\/+$/, ''),
    mistralApiKey: env.MISTRAL_API_KEY?.trim() || undefined,
    mistralBaseUrl: env.MISTRAL_BASE_URL?.trim() || DEFAULT_MISTRAL_BASE_URL,
    model: env.AGENT_MODEL?.trim() || DEFAULT_MODEL,
    reasoningEffort: effort as ReasoningEffort,
    transcribeModel: env.MISTRAL_TRANSCRIBE_MODEL?.trim() || DEFAULT_TRANSCRIBE_MODEL,
    realtimeModel: env.MISTRAL_REALTIME_MODEL?.trim() || DEFAULT_REALTIME_MODEL,
    ttsModel: env.MISTRAL_TTS_MODEL?.trim() || DEFAULT_TTS_MODEL,
    ttsVoice: env.MISTRAL_TTS_VOICE?.trim() || DEFAULT_TTS_VOICE,
    openaiApiKey: env.OPENAI_API_KEY?.trim() || undefined,
    openaiBaseUrl: (env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiRealtimeModel: env.OPENAI_REALTIME_MODEL?.trim() || DEFAULT_OPENAI_REALTIME_MODEL,
    openaiRealtimeMiniModel: env.OPENAI_REALTIME_MINI_MODEL?.trim() || DEFAULT_OPENAI_REALTIME_MINI_MODEL,
    openaiVoice: env.OPENAI_VOICE?.trim() || 'marin',
    openaiTranscribeModel: env.OPENAI_TRANSCRIBE_MODEL?.trim() || 'gpt-4o-transcribe',
    databaseUrl: env.AGENT_DATABASE_URL?.trim() || undefined,
    allowedOrigins: (env.AGENT_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    maxSteps: Number(env.AGENT_MAX_STEPS || 10),
    requestTimeoutMs: Number(env.AGENT_REQUEST_TIMEOUT_MS || 120_000),
  }
}
