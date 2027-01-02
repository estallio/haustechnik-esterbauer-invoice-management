// Parity: everything the UI can do is covered by an assistant tool (or deliberately excluded). The test enumerates the
// UI's own commands (editor) and mutation hooks (API) – a new command/hook fails here until it is mapped to a
// capability in @hte/shared `UI_CAPABILITIES`, and every action of the registry has an implementation in the executor.
import { ASSISTANT_ACTION_NAMES, CLIENT_TOOL_NAMES, CONFIRMED_ACTIONS, UI_CAPABILITIES } from '@hte/shared'
import { describe, expect, it } from 'vitest'
import * as queries from '@/api/queries'
import * as commands from '@/features/editor/commands'
import { ActionError, prepareAction } from './actions'
import type { ActionDeps } from './actions'

/** UI command (editor) → capability. */
const COMMANDS: Record<string, string> = {
  addPosition: 'item.addPosition',
  // „+“ above the first row; the assistant adds and moves (move_item) for that
  addPositionAtStart: 'item.addPosition',
  addGroup: 'item.addGroup',
  addAlternativeTo: 'item.addAlternative',
  duplicate: 'item.duplicate',
  remove: 'item.remove',
  move: 'item.move',
  toGroups: 'item.toGroups',
  setLine: 'item.update',
  insertLine: 'catalog.insert',
  articleLine: 'catalog.insert',
}

/** Mutation hook (API) → capability. */
const MUTATIONS: Record<string, string> = {
  useSignIn: 'excluded:auth',
  useCreateDocument: 'document.create',
  useUpdateDocument: 'document.header',
  useDuplicateDocument: 'document.duplicate',
  useConvertOffer: 'document.convert',
  useIssueDocument: 'document.issue',
  useDeleteDocument: 'document.delete',
  useCreateCustomer: 'customer.create',
  useUpdateCustomer: 'customer.update',
  useDeleteCustomer: 'customer.delete',
  useSiteMutations: 'site.create',
  useFileMutations: 'files.upload',
  useSettingsMutations: 'settings.update',
  // old documents, Datanorm catalogs and discount groups (settings → Import)
  useImportMutations: 'import.legacy',
  // portal logins of the suppliers (settings → Lieferanten); never for agents
  useSupplierAccountMutations: 'supplier.account',
  useSupplierFetchMutations: 'supplier.fetch',
  useMailboxMutations: 'mailbox.settings',
  useMailAccountMutations: 'mail.account',
  useDocumentMailMutations: 'document.send',
}

/** Read tools of the server (MCP allowlist of the agent; checked against the allowlist in the agent's tests). */
const READ_TOOLS = new Set([
  'search_documents', 'get_document', 'customer_overview', 'find_number_gaps', 'search_items', 'search_articles', 'get_article', 'search_customers',
  'get_customer', 'calculate_totals', 'check_document', 'list_suppliers', 'compare_prices', 'article_to_position', 'list_customer_sites', 'list_files',
  'get_company_settings', 'get_number_ranges',
])

describe('assistant parity with the UI', () => {
  it('every editor command of the UI is mapped to a capability', () => {
    const exported = Object.entries(commands).filter(([, v]) => typeof v === 'function').map(([k]) => k)
    for (const name of exported) expect(COMMANDS[name], `editor command ${name} has no capability`).toBeDefined()
    for (const capability of Object.values(COMMANDS)) expect(UI_CAPABILITIES[capability], capability).toBeDefined()
  })

  it('every mutation hook of the UI is mapped to a capability', () => {
    const hooks = Object.keys(queries).filter((k) => /^use(Create|Update|Delete|Duplicate|Convert|Issue|Sign|.*Mutations)/.test(k))
    for (const name of hooks) expect(MUTATIONS[name], `mutation hook ${name} has no capability`).toBeDefined()
    for (const capability of Object.values(MUTATIONS)) if (!capability.startsWith('excluded:')) expect(UI_CAPABILITIES[capability], capability).toBeDefined()
  })

  it('every capability is covered by existing tools or deliberately excluded with a reason', () => {
    const tools = new Set([...CLIENT_TOOL_NAMES, ...READ_TOOLS])
    const covered = new Set<string>()
    for (const [id, capability] of Object.entries(UI_CAPABILITIES)) {
      if (capability.excluded) {
        expect(capability.excluded.length, id).toBeGreaterThan(10)
        continue
      }
      expect(capability.tools?.length, id).toBeGreaterThan(0)
      for (const tool of capability.tools ?? []) {
        expect(tools.has(tool), `${id}: unknown tool ${tool}`).toBe(true)
        covered.add(tool)
      }
    }
    // …and every action is reachable from some capability.
    for (const action of ASSISTANT_ACTION_NAMES) expect(covered.has(action), `action ${action} not in UI_CAPABILITIES`).toBe(true)
  })

  it('the executor implements every action of the registry (invalid input → German ActionError, never „unhandled“)', async () => {
    const deps = { api: { get: async () => ({}) } } as unknown as ActionDeps
    for (const name of ASSISTANT_ACTION_NAMES) {
      const attempt = Promise.resolve().then(() => prepareAction(name, { invalid: true }, deps))
      await expect(attempt, name).rejects.toBeInstanceOf(ActionError)
      await expect(attempt, name).rejects.toThrow(/Ungültige Eingabe/)
    }
  })

  it('only issuing and deleting need a confirmation card', () => {
    expect([...CONFIRMED_ACTIONS].sort()).toEqual(['delete_customer', 'delete_document', 'delete_site', 'issue_document'])
  })
})
