import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { formatUsage } from '../src/model-layer.ts'
import { compactSchema } from '../src/tool-schema.ts'
import { scriptedModel } from '../src/scripted-model.ts'
import { chatRequest, createTestApp, readUiStream, startFakeApi, userMessage } from './helpers.ts'
import type { FakeApi } from './helpers.ts'

describe('model layer', () => {
  let api: FakeApi
  beforeAll(async () => {
    api = await startFakeApi({ allTools: true })
  })
  afterAll(async () => {
    await api.close()
  })

  it('compacts schemas: bounds and noise go, types, enums, descriptions, required and property names stay', () => {
    const schema = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      required: ['minimum'],
      properties: {
        minimum: { type: 'number', minimum: 0, maximum: 10, description: 'a field called minimum' },
        list: { type: 'array', maxItems: 5, items: { type: 'string', enum: ['A', 'B'], maxLength: 3 } },
      },
    }
    expect(compactSchema(schema)).toEqual({
      type: 'object',
      required: ['minimum'],
      properties: {
        minimum: { type: 'number', description: 'a field called minimum' },
        list: { type: 'array', items: { type: 'string', enum: ['A', 'B'] } },
      },
    })
  })

  it('the model gets the compact tool schemas', async () => {
    const model = scriptedModel(() => ({ text: 'ok' }))
    const app = await createTestApp(api.url, model)
    await readUiStream(await app.fetch(chatRequest({ threadId: 'ml', messages: [userMessage('Hallo')] })))
    const text = JSON.stringify(model.doStreamCalls[0]!.tools)
    expect(text).toContain('add_positions')
    expect(text).not.toMatch(/"(maxLength|additionalProperties|\$schema)"/)
  })

  it('formats usage with the cache share', () => {
    expect(formatUsage({ input: 20000, cached: 15000, output: 120 })).toBe('[agent] tokens in 20000 (cache 15000, 75 %) out 120')
  })
})
