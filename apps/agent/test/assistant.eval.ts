// Eval against the real model (DeepSeek V4.1 Flash on Mistral). Skipped without MISTRAL_API_KEY.
// `MISTRAL_API_KEY=… pnpm --filter @hte/agent eval` (the server tools are answered by a fake API with canned results; only the
// model's choices are checked). Expect some misses with a preview model: the output lists them; a pass rate is printed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { EVAL_CASES } from './eval-cases.ts'
import { auth, chatRequest, readUiStream, startFakeApi, userMessage } from './helpers.ts'
import type { FakeApi } from './helpers.ts'

const key = process.env.MISTRAL_API_KEY
let api: FakeApi

describe.skipIf(!key)('assistant eval (real model)', () => {
  beforeAll(async () => {
    api = await startFakeApi({ allTools: true })
  })
  afterAll(async () => {
    await api?.close()
  })

  const view = { activeTabId: 'home', layout: 'single', splitTabIds: [], tabs: [{ id: 'home', target: { page: 'documents' }, title: 'Angebote & Rechnungen', dirty: false, openedBy: 'user' }] }

  for (const [index, c] of EVAL_CASES.entries()) {
    it(`${String(index + 1).padStart(2, '0')} ${c.text}`, async () => {
      const app = await createApp({ config: { ...loadConfig(), apiUrl: api.url } })
      const before = api.toolCalls.length
      const out = await readUiStream(await app.fetch(chatRequest({ threadId: `eval-${index}`, messages: [userMessage(c.text)], activeView: view }, auth)))
      expect(out.errors).toEqual([])
      const serverCalls = api.toolCalls.slice(before).map((t) => t.name)
      const uiCalls = out.toolCalls.filter((t) => ['navigate', 'open_tabs', 'focus_tab', 'highlight'].includes(t.toolName))
      const called = new Set([...serverCalls, ...uiCalls.map((t) => t.toolName)])
      for (const name of c.all ?? []) expect(called, `expected ${name}`).toContain(name)
      if (c.anyOf) expect(c.anyOf.some((n) => called.has(n)), `expected one of ${c.anyOf.join(', ')}`).toBe(true)
      for (const name of c.none ?? []) expect(called, `must not call ${name}`).not.toContain(name)
      if (c.ui) {
        const call = uiCalls.find((t) => t.toolName === c.ui!.tool)
        expect(call, `expected UI tool ${c.ui.tool}`).toBeDefined()
        expect(call!.input).toMatchObject(c.ui.input)
      }
    })
  }
})
