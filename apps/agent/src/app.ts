// Hono app: POST /agent/chat (AI SDK UI message stream), POST /agent/transcribe, POST /agent/speech, GET /agent/info,
// GET /health. Live transcription (WebSocket) is attached to the HTTP server in realtime.ts.
import { handleChatStream } from '@mastra/ai-sdk'
import { RequestContext } from '@mastra/core/request-context'
import { createUIMessageStreamResponse } from 'ai'
import type { UIMessageChunk } from 'ai'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { z } from 'zod'
import { ActiveViewSchema } from '@hte/shared'
import { ACTIVE_VIEW_KEY, HISTORY_KEY, AGENT_ID, createAssistant, deleteOldThreads } from './assistant.ts'
import { AuthError, authenticate } from './auth.ts'
import { loadConfig } from './config.ts'
import type { AgentConfig } from './config.ts'
import { createModel, providerOptions, usesMockModel } from './model.ts'
import { formatUsage, withModelLayer } from './model-layer.ts'
import { createServerTools } from './server-tools.ts'
import type { RequestTools } from './server-tools.ts'
import { createUiTools } from './ui-tools.ts'
import { MAX_SPEECH_CHARS, SpeechError, speakWithMistral } from './speech.ts'
import {
  RealtimeSetupError,
  callServerTool,
  clientRealtimeTools,
  createClientSecret,
  customerNames,
  isRealtimeServerTool,
  realtimeInstructions,
  serverRealtimeTools,
  transcriptionPrompt,
} from './openai-realtime.ts'
import { MAX_AUDIO_BYTES, MOCK_TRANSCRIPT, TranscribeError, transcribeWithMistral, validateAudio } from './transcribe.ts'
import type { LanguageModelV4 } from '@ai-sdk/provider'

const ChatBodySchema = z.object({
  /** With memory only the new message(s): the user message, or the assistant message with UI tool results. */
  messages: z.array(z.looseObject({ id: z.string(), role: z.enum(['user', 'assistant', 'system']), parts: z.array(z.unknown()) })).min(1).max(50),
  /** Chat id chosen by the browser; the server namespaces it with the user id. */
  threadId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  activeView: ActiveViewSchema.optional(),
  /**
   * A reopened chat: its earlier part as compact text (the server thread starts fresh after reopening, so the model
   * still knows what was said and done). Sent with every request of a reopened chat.
   */
  history: z.string().max(24_000).optional(),
})

const RealtimeSessionBodySchema = z.object({ activeView: ActiveViewSchema.optional(), variant: z.enum(['full', 'mini']).optional() })
const RealtimeToolBodySchema = z.object({ name: z.string().max(64), arguments: z.record(z.string(), z.unknown()).optional() })

const SpeechBodySchema = z.object({ text: z.string().trim().min(1).max(MAX_SPEECH_CHARS) })

export interface AppDeps {
  config?: AgentConfig
  model?: LanguageModelV4
  fetchImpl?: typeof fetch
  /** Fetch used for the Mistral transcription call (tests). */
  mistralFetch?: typeof fetch
  /** Tests: OpenAI (client secrets). */
  openaiFetch?: typeof fetch
}

/**
 * Timing trace of one chat request (dev only, `AGENT_TRACE=1`): chunk types with seconds since the request started,
 * deltas collapsed, tool names but never content. Shows where a slow turn spends its time.
 */
function tracer(enabled: boolean) {
  const t0 = performance.now()
  const events: string[] = []
  let last = ''
  const at = () => `+${((performance.now() - t0) / 1000).toFixed(1)}s`
  return {
    mark(label: string) {
      if (enabled) events.push(`${at()} ${label}`)
    },
    chunk(chunk: unknown) {
      if (!enabled) return
      const c = chunk as { type?: string; toolName?: string }
      const label = c.toolName ? `${c.type} ${c.toolName}` : (c.type ?? '?')
      if (label === last) return
      last = label
      if (label.endsWith('-delta')) events.push(`${at()} ${label}…`)
      else events.push(`${at()} ${label}`)
    },
    flush() {
      if (enabled && events.length) console.log(`[agent] trace ${events.join(' | ')} | ${at()} end`)
    },
  }
}

/** Calls `cleanup` once the stream has ended, failed or was cancelled by the client; `lastChunk` may add one at the end. */
function withCleanup<T>(stream: ReadableStream<T>, cleanup: () => Promise<void>, onChunk?: (chunk: T) => void, lastChunk?: () => T | undefined): ReadableStream<T> {
  const reader = stream.getReader()
  let done = false
  const finish = async () => {
    if (done) return
    done = true
    await cleanup().catch(() => undefined)
  }
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const { done: end, value } = await reader.read()
        if (end) {
          const last = lastChunk?.()
          if (last !== undefined) controller.enqueue(last)
          controller.close()
          await finish()
        } else {
          onChunk?.(value)
          controller.enqueue(value)
        }
      } catch (error) {
        await finish()
        controller.error(error)
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined)
      await finish()
    },
  })
}

export async function createApp(deps: AppDeps = {}) {
  const config = deps.config ?? loadConfig()
  // Token usage of the real model goes to the log (numbers only, with prompt-cache hits).
  const logUsage = !deps.model && !usesMockModel(config)
  const model = withModelLayer(deps.model ?? createModel(config), { onUsage: logUsage ? (usage) => console.log(formatUsage(usage)) : undefined })
  const mastra = await createAssistant({ model, databaseUrl: config.databaseUrl })
  const cleanUp = () =>
    deleteOldThreads(mastra).catch((error: unknown) => console.error('[agent] deleting old threads failed:', error instanceof Error ? error.message.slice(0, 200) : 'error'))
  void cleanUp()
  setInterval(cleanUp, 86_400_000).unref()
  const uiTools = createUiTools()
  const serverToolset = createServerTools(config)
  const app = new Hono()

  if (config.allowedOrigins.length > 0) app.use('/agent/*', cors({ origin: config.allowedOrigins, credentials: true }))

  app.get('/health', (c) => c.json({ ok: true }))

  app.onError((error, c) => {
    if (error instanceof AuthError) return c.json({ error: error.status === 401 ? 'unauthorized' : 'upstream', message: error.message }, error.status as 401 | 502)
    if (error instanceof TranscribeError) return c.json({ error: error.code, message: error.message }, error.status)
    if (error instanceof SpeechError) return c.json({ error: 'upstream', message: error.message }, error.status)
    if (error instanceof RealtimeSetupError) return c.json({ error: 'upstream', message: error.message }, error.status)
    console.error('[agent]', error instanceof Error ? error.message : 'error')
    return c.json({ error: 'internal_error', message: 'Interner Fehler im Assistenten.' }, 500)
  })

  app.get('/agent/info', async (c) => {
    await authenticate(config.apiUrl, c.req.raw.headers, deps.fetchImpl)
    return c.json({
      model: usesMockModel(config) && !deps.model ? 'mock' : config.model,
      mock: usesMockModel(config) && !deps.model,
      // Conversation providers the server can offer (OpenAI only with a key).
      voice: { openai: !!config.openaiApiKey },
    })
  })

  // Voice input: one recording (multipart `audio`, optional `duration` in seconds) -> { text }. Held in memory only.
  app.post(
    '/agent/transcribe',
    bodyLimit({ maxSize: MAX_AUDIO_BYTES + 256 * 1024, onError: (c) => c.json({ error: 'too_large', message: 'Die Aufnahme ist zu groß (höchstens 25 MB).' }, 413) }),
    async (c) => {
      await authenticate(config.apiUrl, c.req.raw.headers, deps.fetchImpl)
      const form = await c.req.formData().catch(() => null)
      if (!form) throw new TranscribeError('no_audio')
      const audio = validateAudio(form.get('audio'), form.get('duration'))
      if (!config.mistralApiKey) return c.json({ text: MOCK_TRANSCRIPT, mock: true })
      return c.json({ text: await transcribeWithMistral(audio, config, deps.mistralFetch) })
    },
  )

  // Spoken answers: { text } (one or a few sentences) -> audio/mpeg. Without a key (test mode): 204, the app stays silent.
  app.post('/agent/speech', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'payload_too_large', message: 'Text zu lang.' }, 413) }), async (c) => {
    await authenticate(config.apiUrl, c.req.raw.headers, deps.fetchImpl)
    const body = SpeechBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', message: `Text fehlt oder ist zu lang (höchstens ${MAX_SPEECH_CHARS} Zeichen).` }, 400)
    if (!config.mistralApiKey) return c.body(null, 204)
    const audio = await speakWithMistral(body.data.text, config, deps.mistralFetch)
    return c.body(audio as Uint8Array<ArrayBuffer>, 200, { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' })
  })

  // Conversation mode with OpenAI Realtime: a short-lived client secret for the browser's WebRTC session.
  app.post('/agent/realtime/openai/session', bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'payload_too_large', message: 'Anfrage zu groß.' }, 413) }), async (c) => {
    const { user, forward } = await authenticate(config.apiUrl, c.req.raw.headers, deps.fetchImpl)
    if (!config.openaiApiKey) return c.json({ error: 'not_configured', message: 'OpenAI ist nicht eingerichtet (OPENAI_API_KEY fehlt).' }, 404)
    const body = RealtimeSessionBodySchema.safeParse(await c.req.json().catch(() => ({})))
    if (!body.success) return c.json({ error: 'invalid_request', message: 'Ungültige Anfrage.' }, 422)
    let serverTools
    let names: string[]
    try {
      ;[serverTools, names] = await Promise.all([serverRealtimeTools(config, forward), customerNames(config, forward)])
    } catch {
      return c.json({ error: 'upstream', message: 'Die Werkzeuge des Assistenten sind gerade nicht erreichbar.' }, 502)
    }
    const model = body.data.variant === 'mini' ? config.openaiRealtimeMiniModel : config.openaiRealtimeModel
    const prompt = transcriptionPrompt(names)
    const secret = await createClientSecret(
      config,
      { model, instructions: realtimeInstructions(body.data.activeView, user.name), tools: [...serverTools, ...clientRealtimeTools()], transcriptionPrompt: prompt },
      deps.openaiFetch,
    )
    // The browser adds the assistant's last words to the hint after each answer (short replies like „das neueste“).
    const transcription = { model: config.openaiTranscribeModel, prompt }
    return c.json({ clientSecret: secret.value, expiresAt: secret.expiresAt, model, callsUrl: `${config.openaiBaseUrl}/realtime/calls`, transcription })
  })

  // A read-only server tool the OpenAI model called (allowlist, as the user).
  app.post('/agent/realtime/tool', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'payload_too_large', message: 'Anfrage zu groß.' }, 413) }), async (c) => {
    const { forward } = await authenticate(config.apiUrl, c.req.raw.headers, deps.fetchImpl)
    const body = RealtimeToolBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success || !isRealtimeServerTool(body.data.name)) return c.json({ error: 'invalid_request', message: 'Unbekanntes Werkzeug.' }, 422)
    try {
      return c.json({ output: await callServerTool(config, forward, body.data.name, body.data.arguments) })
    } catch {
      return c.json({ error: 'upstream', message: 'Das Werkzeug ist gerade nicht erreichbar.' }, 502)
    }
  })

  app.post('/agent/chat', bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: 'payload_too_large', message: 'Anfrage zu groß.' }, 413) }), async (c) => {
    const { user, forward } = await authenticate(config.apiUrl, c.req.raw.headers, deps.fetchImpl)
    const parsed = ChatBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid_request', message: 'Ungültige Anfrage.' }, 422)
    const { messages, threadId, activeView, history } = parsed.data
    const trace = tracer(process.env.AGENT_TRACE === '1')

    // Server tools: the API's MCP endpoint with the caller's own credentials (nothing is shared between users but the
    // tool definitions).
    let serverTools: RequestTools
    try {
      serverTools = await serverToolset.forRequest(forward)
    } catch (error) {
      console.error('[agent] MCP not reachable:', error instanceof Error ? error.message : 'error')
      return c.json({ error: 'upstream', message: 'Die Werkzeuge des Assistenten sind gerade nicht erreichbar.' }, 502)
    }

    trace.mark('tools listed')
    const requestContext = new RequestContext()
    if (activeView) requestContext.set(ACTIVE_VIEW_KEY, activeView)
    if (history) requestContext.set(HISTORY_KEY, history)
    const timeout = AbortSignal.timeout(config.requestTimeoutMs)

    try {
      // Mastra ships its own copy of the AI SDK v7 types; the stream is the same UI message chunk stream.
      const stream = (await handleChatStream({
        mastra,
        agentId: AGENT_ID,
        version: 'v7',
        sendReasoning: false,
        onError: (error: unknown) => {
          // Only the message (provider errors carry no secrets); the user gets a generic text.
          console.error('[agent] stream error:', error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500))
          return 'Der Assistent konnte nicht antworten. Bitte versuche es noch einmal.'
        },
        params: {
          messages: messages as never,
          memory: { thread: `${user.id}:${threadId}`, resource: user.id },
          requestContext,
          toolsets: { hte: serverTools.tools as never },
          clientTools: uiTools as never,
          maxSteps: config.maxSteps,
          providerOptions: providerOptions(config),
          // A stalled model call must not leave the panel waiting forever; a closed browser tab stops the run.
          abortSignal: AbortSignal.any([c.req.raw.signal, timeout]),
        },
      })) as unknown as ReadableStream<UIMessageChunk>
      trace.mark('stream open')
      return createUIMessageStreamResponse({
        stream: withCleanup(
          stream,
          async () => {
            trace.flush()
            await serverTools.close()
          },
          (chunk) => trace.chunk(chunk),
          // An aborted run ends without an error of its own; the user must see why there is no answer.
          () => (timeout.aborted ? { type: 'error', errorText: 'Das hat zu lange gedauert. Bitte versuche es noch einmal.' } : undefined),
        ),
      })
    } catch (error) {
      await serverTools.close()
      throw error
    }
  })

  return app
}
