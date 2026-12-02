// Scripted language model (AI SDK mock model): decides from the conversation which tools to call and what to answer.
// Used in tests (with a script per test) and as the dev model when MISTRAL_API_KEY is not set (`devScript`).
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'

export interface ToolResultSeen {
  toolName: string
  value: unknown
  /** Text of the result (MCP text content, or JSON). */
  text: string
}

export interface ScriptContext {
  /** Text of the last user message. */
  userText: string
  /** Tool results since the last user message, oldest first. */
  results: ToolResultSeen[]
  /** Tool calls made since the last user message. */
  calledTools: string[]
}

export type ScriptReply = { toolCalls: { toolName: string; input: unknown }[] } | { text: string }
export type Script = (ctx: ScriptContext) => ScriptReply

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
}

type PromptPart = { type: string; [key: string]: unknown }

function textOfOutput(output: unknown): string {
  const out = output as { type?: string; value?: unknown } | undefined
  const value = out && typeof out === 'object' && 'value' in out ? out.value : output
  if (typeof value === 'string') return value
  const content = (value as { content?: { type: string; text?: string }[] } | undefined)?.content
  if (Array.isArray(content)) return content.map((c) => c.text ?? '').join('\n')
  return JSON.stringify(value)
}

/** Reads the context a script needs from the prompt (messages in AI SDK v4 prompt format). */
export function scriptContext(prompt: LanguageModelV4CallOptions['prompt']): ScriptContext {
  let lastUser = -1
  prompt.forEach((m, i) => {
    if (m.role === 'user') lastUser = i
  })
  const user = lastUser >= 0 ? prompt[lastUser] : undefined
  const userText =
    user && user.role === 'user' ? (user.content as unknown as PromptPart[]).filter((p) => p.type === 'text').map((p) => String(p.text)).join('\n') : ''
  const results: ToolResultSeen[] = []
  const calledTools: string[] = []
  for (const message of prompt.slice(lastUser + 1)) {
    if (message.role === 'assistant') {
      for (const part of message.content as unknown as PromptPart[]) if (part.type === 'tool-call') calledTools.push(String(part.toolName))
    }
    if (message.role === 'tool') {
      for (const part of message.content as unknown as PromptPart[]) {
        if (part.type !== 'tool-result') continue
        const output = part.output as { value?: unknown } | undefined
        results.push({ toolName: String(part.toolName), value: output?.value ?? output, text: textOfOutput(part.output) })
      }
    }
  }
  return { userText, results, calledTools }
}

function streamOf(reply: ScriptReply): ReadableStream<LanguageModelV4StreamPart> {
  const parts: LanguageModelV4StreamPart[] = [{ type: 'stream-start', warnings: [] }]
  if ('toolCalls' in reply) {
    reply.toolCalls.forEach((call, i) => {
      parts.push({ type: 'tool-call', toolCallId: `call-${Date.now().toString(36)}-${i}`, toolName: call.toolName, input: JSON.stringify(call.input) })
    })
    parts.push({ type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage })
  } else {
    parts.push({ type: 'text-start', id: 't1' })
    // A few chunks so the UI shows streaming.
    const words = reply.text.split(/(?<=\s)/)
    for (let i = 0; i < words.length; i += 3) parts.push({ type: 'text-delta', id: 't1', delta: words.slice(i, i + 3).join('') })
    parts.push({ type: 'text-end', id: 't1' })
    parts.push({ type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage })
  }
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  })
}

export function scriptedModel(script: Script, modelId = 'scripted-mock'): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'mock',
    modelId,
    doStream: async (options) => ({ stream: streamOf(script(scriptContext(options.prompt))) }),
    doGenerate: async (options) => {
      const reply = script(scriptContext(options.prompt))
      return {
        content:
          'toolCalls' in reply
            ? reply.toolCalls.map((c, i) => ({ type: 'tool-call' as const, toolCallId: `call-${i}`, toolName: c.toolName, input: JSON.stringify(c.input) }))
            : [{ type: 'text' as const, text: reply.text }],
        finishReason: { unified: 'toolCalls' in reply ? 'tool-calls' : 'stop', raw: undefined },
        usage,
        warnings: [],
      }
    },
  })
}

export type { LanguageModelV4 }
