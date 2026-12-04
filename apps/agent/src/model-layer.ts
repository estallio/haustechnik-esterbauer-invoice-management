// A thin layer around the chat model (AI SDK middleware), for cost:
// - Tool schemas go to the model without bounds (lengths, ranges, item counts), `$schema` and `additionalProperties`.
//   They are sent with every step (≈ ¼ of the tool text) and rarely change what the model does; the tools still
//   validate the full schemas (zod here, the API and the browser's executor).
// - Token usage per model call (with prompt-cache hits) goes to the log – numbers only, no content.
import type { LanguageModelV4, LanguageModelV4Middleware, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider'
import { wrapLanguageModel } from 'ai'

const SCHEMA_NOISE = new Set([
  '$schema', 'additionalProperties', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems',
])

/** A JSON schema without the keys the model does not need. Property names are kept even if they look like noise. */
export function compactSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(compactSchema)
  if (!schema || typeof schema !== 'object') return schema
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]): [string, unknown][] => {
      if (key === 'properties' && value && typeof value === 'object')
        return [[key, Object.fromEntries(Object.entries(value).map(([name, property]) => [name, compactSchema(property)]))]]
      return SCHEMA_NOISE.has(key) ? [] : [[key, compactSchema(value)]]
    }),
  )
}

export type Usage = { input: number; cached: number; output: number }

function usageOf(usage: LanguageModelV4Usage | undefined): Usage | undefined {
  if (!usage) return undefined
  return { input: usage.inputTokens.total ?? 0, cached: usage.inputTokens.cacheRead ?? 0, output: usage.outputTokens.total ?? 0 }
}

export function formatUsage(u: Usage): string {
  const share = u.input ? Math.round((u.cached / u.input) * 100) : 0
  return `[agent] tokens in ${u.input} (cache ${u.cached}, ${share} %) out ${u.output}`
}

export function withModelLayer(model: LanguageModelV4, options: { onUsage?: (usage: Usage) => void } = {}): LanguageModelV4 {
  const middleware: LanguageModelV4Middleware = {
    specificationVersion: 'v4',
    transformParams: async ({ params }) => ({
      ...params,
      tools: params.tools?.map((tool) => (tool.type === 'function' ? { ...tool, inputSchema: compactSchema(tool.inputSchema) as typeof tool.inputSchema } : tool)),
    }),
    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate()
      const usage = usageOf(result.usage)
      if (usage) options.onUsage?.(usage)
      return result
    },
    wrapStream: async ({ doStream }) => {
      const { stream, ...rest } = await doStream()
      const observed = stream.pipeThrough(
        new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
          transform(part, controller) {
            if (part.type === 'finish') {
              const usage = usageOf(part.usage)
              if (usage) options.onUsage?.(usage)
            }
            controller.enqueue(part)
          },
        }),
      )
      return { stream: observed, ...rest }
    },
  }
  return wrapLanguageModel({ model, middleware }) as LanguageModelV4
}
