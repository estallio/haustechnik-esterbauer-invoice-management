import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { ASK_USER_TOOL, ASSISTANT_ACTIONS, ASSISTANT_ACTION_NAMES, CLIENT_TOOL_NAMES, CONFIRMED_ACTIONS, UI_CAPABILITIES } from './assistantActions.ts'
import { UI_TOOLS } from './targets.ts'

describe('assistant action registry', () => {
  it('every action has a German description, a label and a JSON-schema-able input (what the model sees)', () => {
    for (const name of ASSISTANT_ACTION_NAMES) {
      const def = ASSISTANT_ACTIONS[name]
      expect(def.description.length, name).toBeGreaterThan(30)
      expect(def.label.length, name).toBeGreaterThan(3)
      const schema = z.toJSONSchema(def.inputSchema, { io: 'input' }) as { type: string }
      expect(schema.type, name).toBe('object')
    }
    expect((z.toJSONSchema(ASK_USER_TOOL.inputSchema) as { required: string[] }).required).toEqual(['question'])
  })

  it('client tool names are unique (view tools, ask_user, actions)', () => {
    expect(new Set(CLIENT_TOOL_NAMES).size).toBe(CLIENT_TOOL_NAMES.length)
    for (const name of Object.keys(UI_TOOLS)) expect(ASSISTANT_ACTION_NAMES as string[]).not.toContain(name)
  })

  it('only issue and delete need a confirmation', () => {
    expect([...CONFIRMED_ACTIONS].sort()).toEqual(['delete_customer', 'delete_document', 'delete_site', 'issue_document'])
  })

  it('typical spoken inputs parse; invalid ones are rejected', () => {
    expect(ASSISTANT_ACTIONS.add_positions.inputSchema.safeParse({ documentId: 'd1', positions: [{ title: 'Kupferrohr', quantity: 3.5, unit: 'METERS', unitPriceEuro: 12.5 }] }).success).toBe(true)
    expect(ASSISTANT_ACTIONS.update_item.inputSchema.safeParse({ documentId: 'd1', ref: '2.3', changes: { quantity: 5 } }).success).toBe(true)
    expect(ASSISTANT_ACTIONS.add_positions.inputSchema.safeParse({ documentId: 'd1', positions: [] }).success).toBe(false)
    expect(ASSISTANT_ACTIONS.add_positions.inputSchema.safeParse({ documentId: 'd1', positions: [{ title: 'X', unit: 'KILO' }] }).success).toBe(false)
    expect(ASSISTANT_ACTIONS.create_customer.inputSchema.safeParse({ address: 'ohne Namen' }).success).toBe(false)
  })

  it('every capability has tools or a reason', () => {
    for (const [id, c] of Object.entries(UI_CAPABILITIES)) expect(Boolean(c.tools?.length) !== Boolean(c.excluded), id).toBe(true)
  })
})
