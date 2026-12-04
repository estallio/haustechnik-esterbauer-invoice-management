// Tool schemas as the model sees them – one rule for both ways the assistant talks to a model (text chat via the
// model layer, conversation mode with OpenAI Realtime via the session config): without bounds (lengths, ranges, item
// counts), `$schema` and `additionalProperties`. They are sent with every step (≈ ¼ of the tool text) and rarely change
// what the model does; the tools still validate the full schemas (zod here, the API and the browser's executor).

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
