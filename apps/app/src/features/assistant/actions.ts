// Executor of the assistant's actions (registry: ASSISTANT_ACTIONS in @hte/shared). The assistant acts as the
// signed-in user through the same code paths as the UI: the REST client for records, the editor store for documents
// (one undo step per action, autosave/version as usual). Every change opens/focuses the tab where it happens and is
// highlighted there; every action except issuing/deleting returns an undo. Issuing and deleting records that existed
// before the conversation get an approval card first (`requiresConfirmation`, see pending.ts). The outcome (ids,
// checks, warnings) goes back to the model as the tool result.
import { ASSISTANT_ACTIONS, DOCUMENT_TYPE_LABELS, calculateDocumentTotals, formatMoney, randomId } from '@hte/shared'
import type { ActionOutcome, AppTarget, AssistantActionDef, AssistantActionInput, AssistantActionName, Check, Offer } from '@hte/shared'
import type { QueryClient } from '@tanstack/react-query'
import { api, isApiError } from '@/api/client'
import { qk } from '@/api/queries'
import type { IssueResult } from '@/api/queries'
import type { Article, Customer, CustomerOverview, DocumentChecksResult, DocumentDeleteResult, DocumentResult, Me, Site, StoredDocument } from '@/api/types'
import { documentTabTitle } from '@/features/documents/actions'
import { conversionChoices } from '@/features/documents/convert'
import { editorQueryClient, ensureEditor, forgetEditors, getEditor } from '@/features/editor/editorStore'
import type { EditorController } from '@/features/editor/editorStore'
import { fieldId } from '@/features/editor/live'
import { draftDocument } from '@/features/editor/model'
import { errorMessage } from '@/lib/errors'
import { today } from '@/lib/format'
import { workspaceStore } from '@/workspace/store'
import { ActionError, outlineOf, planEditorAction, resolveRef } from './editorActions'
import type { EditorActionName, PlanContext } from './editorActions'
import { flash } from './flash'

/** Approval card of an action that needs a confirmation (issue, delete). */
export interface Proposal {
  title: string
  /** What will happen (German, may contain **bold** and „- “ lists). */
  lines: string[]
  warnings: string[]
  /** Cannot be executed (reason); only „Abbrechen“. */
  blocked?: string
  /** Checks shown on the card (issue). */
  checks?: Check[]
  confirmLabel: string
}

/** Takes an action back; resolves with a German message, throws `ActionError` when that is no longer possible. */
export interface Undo {
  run(): Promise<string>
}

/** State of a record: `version` (documents) or `updatedAt` (customers, sites). */
export type Stamp = string | number

export interface ExecResult {
  outcome: ActionOutcome
  undo?: Undo
  /**
   * The record this action created or changed, with its stamp before and after. Left out when somebody else's change
   * may have been saved along: the record then no longer counts as „only touched by this chat“ (see `stillAsCreated`).
   */
  touched?: { id: string; before?: Stamp; after: Stamp }
}

export interface PreparedAction {
  proposal: Proposal
  /** Performs the action (directly, or after the user confirmed the card). */
  execute(): Promise<ExecResult>
}

export interface ActionDeps {
  api: Pick<typeof api, 'get' | 'post' | 'patch' | 'delete'>
  ensureEditor(id: string): Promise<EditorController>
  getEditor(id: string): EditorController | undefined
  /** Opens (or focuses) a tab. */
  openTab(target: AppTarget, title?: string): string
  /** Closes the tabs showing these records (deleted). */
  closeTabsOf(page: 'document' | 'customer', ids: string[]): void
  forgetEditors(ids: string[]): void
  invalidate(what: 'documents' | 'customers' | 'files'): void
  /** Highlights what changed (CSS selectors), once it is rendered. */
  flash(selectors: string[]): void
  isAdmin(): boolean
  today(): string
  newId(): string
}

export function defaultActionDeps(client: QueryClient | null = editorQueryClient()): ActionDeps {
  return {
    api,
    ensureEditor,
    getEditor,
    openTab: (target, title) => workspaceStore.getState().openTab(target, { openedBy: 'assistant', ...(title ? { title } : {}) }),
    closeTabsOf: (page, ids) => {
      const ws = workspaceStore.getState()
      const tabs = ws.tabs.filter((t) => t.target.page === page && ids.includes((t.target as { id: string }).id))
      ws.closeTabs(tabs.map((t) => t.id))
    },
    forgetEditors,
    invalidate: (what) => {
      if (!client) return
      const keys = { documents: [qk.documents.all, qk.customers.all, qk.files.all], customers: [qk.customers.all, qk.documents.all], files: [qk.files.all] }[what]
      for (const queryKey of keys) void client.invalidateQueries({ queryKey })
    },
    flash,
    isAdmin: () => (client?.getQueryData(qk.me) as Me | null | undefined)?.role === 'admin',
    today,
    newId: randomId,
  }
}

const enc = encodeURIComponent
const firstLine = (text: string) => text.split('\n')[0]?.trim() || '(ohne Name)'
const docName = (doc: Pick<StoredDocument, 'type' | 'number'>) => `${DOCUMENT_TYPE_LABELS[doc.type]} ${doc.number ?? '(Entwurf)'}`
const checkMessages = (checks: readonly Check[]) => checks.filter((c) => c.severity !== 'info' || c.code === 'NUMBER_FREED').map((c) => c.message)
const flashKey = (key: string) => `[data-flash-key="${key}"]`

/** Validates the model's input with the registry schema; German message on errors. */
export function parseActionInput<N extends AssistantActionName>(name: N, raw: unknown): AssistantActionInput<N> {
  const parsed = ASSISTANT_ACTIONS[name].inputSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new ActionError(`Ungültige Eingabe${issue?.path.length ? ` (${issue.path.join('.')})` : ''}: ${issue?.message ?? 'bitte prüfen'}.`)
  }
  return parsed.data as AssistantActionInput<N>
}

export const requiresConfirmation = (name: AssistantActionName) => (ASSISTANT_ACTIONS[name] as AssistantActionDef).requiresConfirmation === true

const proposal = (name: AssistantActionName, p: Partial<Proposal> & Pick<Proposal, 'lines'>): Proposal => ({
  title: ASSISTANT_ACTIONS[name].label,
  warnings: [],
  confirmLabel: 'Ausführen',
  ...p,
})

const CUSTOMER_KEYS = ['name', 'address', 'isBusiness', 'uid', 'email', 'phone', 'notes'] as const
const emptyToNull = (value: string | undefined) => (value === undefined ? undefined : value.trim() || null)

function customerBody(c: Partial<AssistantActionInput<'create_customer'>>) {
  return {
    ...(c.name !== undefined ? { name: c.name.trim() } : {}),
    ...(c.address !== undefined ? { address: c.address.trim() } : {}),
    ...(c.isBusiness !== undefined ? { isBusiness: c.isBusiness } : {}),
    ...(c.uid !== undefined ? { uid: emptyToNull(c.uid) } : {}),
    ...(c.email !== undefined ? { email: emptyToNull(c.email) } : {}),
    ...(c.phone !== undefined ? { phone: emptyToNull(c.phone) } : {}),
    ...(c.notes !== undefined ? { notes: c.notes } : {}),
  }
}

/** Saves pending edits of an open document before a server-side operation on it (as the UI does). */
async function flushIfOpen(deps: ActionDeps, id: string): Promise<void> {
  const editor = deps.getEditor(id)
  if (editor && !(await editor.flush())) throw new ActionError('Die offenen Änderungen am Beleg konnten nicht gespeichert werden – bitte zuerst im Editor speichern.')
}

/**
 * Undo of a created draft: delete it, but only while nobody changed it since (version) and it was never issued.
 * `restore` runs afterwards (e.g. the offer's status after a conversion).
 */
function deleteCreatedDocument(deps: ActionDeps, created: StoredDocument, restore?: () => Promise<void>): Undo {
  return {
    async run() {
      const editor = deps.getEditor(created.id)
      if (editor?.pending) throw new ActionError(`${docName(created)} wurde inzwischen bearbeitet – bitte im Beleg selbst löschen.`)
      const { document } = await deps.api.get<DocumentResult>(`/api/documents/${enc(created.id)}`)
      if (document.issuedAt) throw new ActionError(`${docName(document)} ist bereits ausgestellt und lässt sich nicht mehr zurücknehmen.`)
      if (document.version !== created.version)
        throw new ActionError(`${docName(document)} wurde inzwischen geändert (z. B. Positionen) – bitte im Beleg selbst löschen, wenn er weg soll.`)
      await deps.api.delete(`/api/documents/${enc(created.id)}`)
      deps.forgetEditors([created.id])
      deps.closeTabsOf('document', [created.id])
      await restore?.()
      deps.invalidate('documents')
      return `${docName(document)} wieder gelöscht.`
    },
  }
}

/**
 * Prepares an action: validates the input and loads what is needed. Throws `ActionError` (German) when the input is
 * invalid – the caller returns that to the model right away. For actions with confirmation the proposal is the card.
 */
export async function prepareAction(name: AssistantActionName, raw: unknown, deps: ActionDeps = defaultActionDeps()): Promise<PreparedAction> {
  const load = <T>(path: string, query?: Record<string, string>) => deps.api.get<T>(path, query)
  try {
    switch (name) {
      // ---------- Customers and sites ----------
      case 'create_customer': {
        const input = parseActionInput(name, raw)
        return {
          proposal: proposal(name, { lines: [] }),
          async execute() {
            const customer = await deps.api.post<Customer>('/api/customers', customerBody(input))
            deps.invalidate('customers')
            deps.openTab({ page: 'customer', id: customer.id }, `Kunde · ${firstLine(customer.name)}`)
            deps.flash([flashKey(`customer:${customer.id}`)])
            return {
              outcome: {
                status: 'executed',
                summary: `Kunde „${firstLine(customer.name)}“ angelegt${customer.customerNumber ? ` (${customer.customerNumber})` : ''}.`,
                customerId: customer.id,
                customerNumber: customer.customerNumber,
                name: customer.name,
                address: customer.address,
                isBusiness: customer.isBusiness,
                uid: customer.uid,
                email: customer.email,
                phone: customer.phone,
              },
              touched: { id: customer.id, after: customer.updatedAt },
              undo: {
                async run() {
                  const [now, overview] = await Promise.all([
                    deps.api.get<Customer>(`/api/customers/${enc(customer.id)}`),
                    deps.api.get<CustomerOverview>(`/api/customers/${enc(customer.id)}/overview`),
                  ])
                  if (overview.offers.count + overview.invoices.count > 0)
                    throw new ActionError(`Kunde „${firstLine(now.name)}“ hat inzwischen Belege – bitte in der Kundenansicht löschen, wenn er weg soll.`)
                  if (now.updatedAt !== customer.updatedAt) throw new ActionError(`Kunde „${firstLine(now.name)}“ wurde inzwischen geändert – bitte in der Kundenansicht löschen.`)
                  await deps.api.delete(`/api/customers/${enc(customer.id)}`)
                  deps.closeTabsOf('customer', [customer.id])
                  deps.invalidate('customers')
                  return `Kunde „${firstLine(now.name)}“ wieder gelöscht.`
                },
              },
            }
          },
        }
      }
      case 'update_customer': {
        const input = parseActionInput(name, raw)
        const changed = CUSTOMER_KEYS.filter((k) => input.changes[k] !== undefined)
        if (changed.length === 0) throw new ActionError('Keine Änderung angegeben.')
        return {
          proposal: proposal(name, { lines: [] }),
          async execute() {
            const before = await deps.api.get<Customer>(`/api/customers/${enc(input.customerId)}`)
            const customer = await deps.api.patch<Customer>(`/api/customers/${enc(input.customerId)}`, customerBody(input.changes))
            deps.invalidate('customers')
            deps.openTab({ page: 'customer', id: customer.id }, `Kunde · ${firstLine(customer.name)}`)
            deps.flash([flashKey(`customer:${customer.id}`)])
            return {
              outcome: { status: 'executed', summary: `Kunde „${firstLine(customer.name)}“ geändert (${changed.join(', ')}).`, customerId: customer.id },
              touched: { id: customer.id, before: before.updatedAt, after: customer.updatedAt },
              undo: {
                async run() {
                  const now = await deps.api.get<Customer>(`/api/customers/${enc(customer.id)}`)
                  if (now.updatedAt !== customer.updatedAt) throw new ActionError(`Kunde „${firstLine(now.name)}“ wurde inzwischen wieder geändert – bitte in der Kundenansicht korrigieren.`)
                  const previous = Object.fromEntries(changed.map((k) => [k, before[k]]))
                  await deps.api.patch<Customer>(`/api/customers/${enc(customer.id)}`, previous)
                  deps.invalidate('customers')
                  deps.flash([flashKey(`customer:${customer.id}`)])
                  return `Änderung an Kunde „${firstLine(before.name)}“ zurückgenommen.`
                },
              },
            }
          },
        }
      }
      case 'delete_customer': {
        const input = parseActionInput(name, raw)
        const current = await load<Customer>(`/api/customers/${enc(input.customerId)}`)
        return {
          proposal: proposal(name, {
            lines: [
              `Kunde **${firstLine(current.name)}**${current.customerNumber ? ` (${current.customerNumber})` : ''} endgültig löschen.`,
              'Standorte und Dateien des Kunden werden mitgelöscht; Belege behalten ihre Kundendaten.',
            ],
            confirmLabel: 'Endgültig löschen',
          }),
          async execute() {
            await deps.api.delete(`/api/customers/${enc(input.customerId)}`)
            deps.closeTabsOf('customer', [input.customerId])
            deps.invalidate('customers')
            return { outcome: { status: 'executed', summary: `Kunde „${firstLine(current.name)}“ gelöscht.`, customerId: input.customerId, deleted: true } }
          },
        }
      }
      case 'create_site': {
        const input = parseActionInput(name, raw)
        const base = `/api/customers/${enc(input.customerId)}/sites`
        return {
          proposal: proposal(name, { lines: [] }),
          async execute() {
            const body = { name: input.name.trim(), ...(input.address !== undefined ? { address: input.address } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}) }
            const site = await deps.api.post<Site>(base, body)
            deps.invalidate('customers')
            deps.openTab({ page: 'customer', id: input.customerId, tab: 'sites' })
            deps.flash([flashKey(`site:${site.id}`)])
            return {
              outcome: { status: 'executed', summary: `Standort „${site.name}“ angelegt.`, siteId: site.id, customerId: input.customerId },
              touched: { id: site.id, after: site.updatedAt },
              undo: {
                async run() {
                  await deps.api.delete(`${base}/${enc(site.id)}`)
                  deps.invalidate('customers')
                  return `Standort „${site.name}“ wieder gelöscht.`
                },
              },
            }
          },
        }
      }
      case 'update_site': {
        const input = parseActionInput(name, raw)
        const base = `/api/customers/${enc(input.customerId)}/sites`
        const body = Object.fromEntries(Object.entries(input.changes).filter(([, v]) => v !== undefined))
        if (Object.keys(body).length === 0) throw new ActionError('Keine Änderung angegeben.')
        return {
          proposal: proposal(name, { lines: [] }),
          async execute() {
            const before = (await deps.api.get<{ items: Site[] }>(base)).items.find((s) => s.id === input.siteId)
            if (!before) throw new ActionError('Diesen Standort gibt es beim Kunden nicht.')
            const site = await deps.api.patch<Site>(`${base}/${enc(input.siteId)}`, body)
            deps.invalidate('customers')
            deps.openTab({ page: 'customer', id: input.customerId, tab: 'sites' })
            deps.flash([flashKey(`site:${site.id}`)])
            return {
              outcome: { status: 'executed', summary: `Standort „${site.name}“ geändert.`, siteId: site.id, customerId: input.customerId },
              touched: { id: site.id, before: before.updatedAt, after: site.updatedAt },
              undo: {
                async run() {
                  const previous = Object.fromEntries(Object.keys(body).map((k) => [k, before[k as keyof Site]]))
                  await deps.api.patch<Site>(`${base}/${enc(input.siteId)}`, previous)
                  deps.invalidate('customers')
                  deps.flash([flashKey(`site:${site.id}`)])
                  return `Änderung an Standort „${before.name}“ zurückgenommen.`
                },
              },
            }
          },
        }
      }
      case 'delete_site': {
        const input = parseActionInput(name, raw)
        const customer = await load<Customer>(`/api/customers/${enc(input.customerId)}`)
        const base = `/api/customers/${enc(input.customerId)}/sites`
        const site = (await load<{ items: Site[] }>(base)).items.find((s) => s.id === input.siteId)
        if (!site) throw new ActionError('Diesen Standort gibt es beim Kunden nicht.')
        return {
          proposal: proposal(name, {
            lines: [`Standort **${site.name}** von Kunde ${firstLine(customer.name)} endgültig löschen.`, 'Belege behalten ihre Standortdaten.'],
            confirmLabel: 'Endgültig löschen',
          }),
          async execute() {
            await deps.api.delete(`${base}/${enc(input.siteId)}`)
            deps.invalidate('customers')
            return { outcome: { status: 'executed', summary: `Standort „${site.name}“ gelöscht.`, siteId: input.siteId, customerId: input.customerId, deleted: true } }
          },
        }
      }

      // ---------- Documents ----------
      case 'create_document': {
        const input = parseActionInput(name, raw)
        return {
          proposal: proposal(name, { lines: [] }),
          async execute() {
            const { document, checks } = await deps.api.post<DocumentResult>('/api/documents', input)
            deps.invalidate('documents')
            const tabId = deps.openTab({ page: 'document', id: document.id }, documentTabTitle(document))
            deps.flash([`[data-editor="${document.id}"] .ph`])
            return {
              outcome: {
                status: 'executed',
                summary: `${docName(document)} für ${firstLine(document.customer.name)} angelegt und geöffnet.`,
                documentId: document.id,
                type: document.type,
                number: document.number,
                tabId,
                checks: checkMessages(checks),
              },
              touched: { id: document.id, after: document.version },
              undo: deleteCreatedDocument(deps, document),
            }
          },
        }
      }
      case 'duplicate_document': {
        const input = parseActionInput(name, raw)
        return {
          proposal: proposal(name, { lines: [] }),
          async execute() {
            await flushIfOpen(deps, input.documentId)
            const { document } = await deps.api.post<DocumentResult>(`/api/documents/${enc(input.documentId)}/duplicate`, {})
            deps.invalidate('documents')
            const tabId = deps.openTab({ page: 'document', id: document.id }, documentTabTitle(document))
            deps.flash([`[data-editor="${document.id}"] .ph`])
            return {
              outcome: { status: 'executed', summary: `Kopie angelegt und geöffnet: ${docName(document)}.`, documentId: document.id, number: document.number, tabId },
              touched: { id: document.id, after: document.version },
              undo: deleteCreatedDocument(deps, document),
            }
          },
        }
      }
      case 'convert_offer_to_invoice': {
        const input = parseActionInput(name, raw)
        return {
          proposal: proposal(name, { lines: [] }),
          async execute() {
            await flushIfOpen(deps, input.offerId)
            const editor = deps.getEditor(input.offerId)
            const offer = editor ? draftDocument(editor.state.base, editor.state.draft) : (await deps.api.get<DocumentResult>(`/api/documents/${enc(input.offerId)}`)).document
            if (offer.type !== 'OFFER') throw new ActionError('Nur Angebote lassen sich in eine Rechnung umwandeln.')
            const choices = conversionChoices(offer as Offer)
            if (choices.length > 0 && input.selection === undefined)
              throw new ActionError(
                `Das Angebot hat Alternativen bei Position ${choices.map((c) => c.pos).join(', ')} – frag, was beauftragt wurde, und gib selection an ([] = überall die ursprüngliche Position).`,
              )
            const selection: Record<string, string> = {}
            for (const s of input.selection ?? []) {
              const position = resolveRef(offer.items, s.positionRef)
              const alternative = resolveRef(offer.items, s.alternativeRef)
              if (position.kind !== 'position' || alternative.kind !== 'alternative' || alternative.position.id !== position.position.id)
                throw new ActionError(`„${s.alternativeRef}“ ist keine Alternative zu „${s.positionRef}“.`)
              selection[position.position.id] = alternative.alternative.id
            }
            const offerBefore = (await deps.api.get<DocumentResult>(`/api/documents/${enc(input.offerId)}`)).document
            const result = await deps.api.post<{ invoice: StoredDocument; offer: StoredDocument; checks: Check[] }>(`/api/documents/${enc(input.offerId)}/convert`, { selection })
            deps.invalidate('documents')
            const tabId = deps.openTab({ page: 'document', id: result.invoice.id }, documentTabTitle(result.invoice))
            deps.flash([`[data-editor="${result.invoice.id}"] .ph`])
            return {
              outcome: {
                status: 'executed',
                summary: `Rechnungsentwurf aus ${docName(offerBefore)} erstellt und geöffnet (netto ${formatMoney(result.invoice.totals.netCents)}).`,
                documentId: result.invoice.id,
                tabId,
                checks: checkMessages(result.checks ?? []),
              },
              touched: { id: result.invoice.id, after: result.invoice.version },
              // Undo: delete the invoice and give the offer its status back.
              undo: deleteCreatedDocument(deps, result.invoice, async () => {
                const { document: now } = await deps.api.get<DocumentResult>(`/api/documents/${enc(input.offerId)}`)
                if (now.status !== offerBefore.status) {
                  const updated = await deps.api.patch<DocumentResult>(`/api/documents/${enc(input.offerId)}`, { version: now.version, status: offerBefore.status })
                  deps.getEditor(input.offerId)?.adopt(updated)
                }
              }),
            }
          },
        }
      }
      case 'delete_document': {
        const input = parseActionInput(name, raw)
        const { document } = await load<DocumentResult>(`/api/documents/${enc(input.documentId)}`)
        const issued = document.issuedAt !== null
        return {
          proposal: proposal(name, {
            lines: [
              `**${docName(document)}** (${firstLine(document.customer.name)}${document.subject ? ` · ${document.subject}` : ''}) endgültig löschen.`,
              'Löschen ist endgültig. Hochgeladene Dateien des Belegs werden mitgelöscht.',
              ...(issued ? ['Ausgestellte Rechnung: die Nummer bleibt gesperrt, das PDF bleibt zur Aufbewahrung, der Vorgang wird protokolliert.'] : []),
            ],
            blocked: issued && !deps.isAdmin() ? 'Nur Administratoren dürfen ausgestellte Belege löschen.' : undefined,
            confirmLabel: 'Endgültig löschen',
          }),
          async execute() {
            const result = await deps.api.delete<DocumentDeleteResult>(`/api/documents/${enc(input.documentId)}`, issued ? { confirm: 'true' } : undefined)
            deps.forgetEditors([input.documentId])
            deps.closeTabsOf('document', [input.documentId])
            deps.invalidate('documents')
            return { outcome: { status: 'executed', summary: `${docName(document)} gelöscht.`, documentId: input.documentId, deleted: true, checks: checkMessages(result?.checks ?? []) } }
          },
        }
      }
      case 'issue_document': {
        const input = parseActionInput(name, raw)
        // Same steps as the issue dialog: save pending changes, then the checks of the saved version.
        await flushIfOpen(deps, input.documentId)
        const [checks, { document }] = await Promise.all([
          deps.api.get<DocumentChecksResult>(`/api/documents/${enc(input.documentId)}/checks`),
          deps.api.get<DocumentResult>(`/api/documents/${enc(input.documentId)}`),
        ])
        if (document.type !== 'INVOICE') throw new ActionError('Ausstellen gibt es nur für Rechnungen.')
        deps.openTab({ page: 'document', id: document.id }, documentTabTitle(document))
        return {
          proposal: proposal(name, {
            lines: [
              `**${docName(document)}** für ${firstLine(document.customer.name)} ausstellen: brutto **${formatMoney(document.totals.grossCents)}**.`,
              'Das endgültige PDF wird erzeugt und unveränderbar gespeichert, die Rechnung bekommt die nächste Nummer (falls noch keine) und den Status „Wartet auf Zahlung“.',
              'Liegt das Rechnungsdatum vor heute, wird es auf das Ausstellungsdatum gesetzt.',
            ],
            checks: checks.checks.filter((c) => c.severity !== 'info'),
            blocked: checks.issuable ? undefined : 'Fehler verhindern das Ausstellen – bitte zuerst beheben.',
            confirmLabel: document.issuedAt ? 'Erneut ausstellen' : 'Rechnung ausstellen',
          }),
          async execute() {
            await flushIfOpen(deps, input.documentId)
            let result: IssueResult
            try {
              result = await deps.api.post<IssueResult>(`/api/documents/${enc(input.documentId)}/issue`, { version: document.version })
            } catch (error) {
              // A failed issue may still have moved the version on: the open editor takes it over, or its next save conflicts.
              await deps.getEditor(input.documentId)?.refresh()
              throw error
            }
            deps.getEditor(input.documentId)?.adopt({ document: result.document, checks: result.checks })
            deps.invalidate('documents')
            deps.flash([`[data-editor="${document.id}"] .ph`])
            return {
              outcome: {
                status: 'executed',
                summary: `Rechnung ${result.document.number ?? ''} ausgestellt (PDF fixiert, Status „Wartet auf Zahlung“).`,
                documentId: result.document.id,
                number: result.document.number,
                date: result.document.date,
                pdf: result.file.downloadPath,
                checks: checkMessages(result.checks),
              },
            }
          },
        }
      }

      // ---------- Editor actions ----------
      case 'update_document':
      case 'add_positions':
      case 'update_item':
      case 'remove_items':
      case 'move_item':
      case 'duplicate_item':
      case 'add_group':
      case 'add_alternative':
      case 'convert_to_groups':
      case 'copy_items':
      case 'insert_article':
        return prepareEditorAction(name, raw, deps)
    }
  } catch (error) {
    if (error instanceof ActionError) throw error
    throw new ActionError(errorMessage(error))
  }
}

/** Header field → element to highlight in the editor. */
function headerSelector(documentId: string, key: string): string {
  if (key === 'discountPercent' || key === 'vatRate') return `[data-editor="${documentId}"] .tbar`
  if (key === 'headerText' || key === 'footerText') return `#${CSS.escape(`${documentId}-${key}`)}`
  const field = key === 'customerId' ? 'customer' : key === 'siteId' ? 'site' : key
  return `#${CSS.escape(fieldId(documentId, field))}`
}

function prepareEditorAction(name: EditorActionName, raw: unknown, deps: ActionDeps): PreparedAction {
  const input = parseActionInput(name, raw) as Record<string, unknown> & { documentId: string }
  const documentId = input.documentId
  return {
    proposal: proposal(name, { lines: [] }),
    async execute() {
      const editor = await deps.ensureEditor(documentId)
      const doc = editor.state.base
      // Edits of the user that are saved along make the document more than this chat's own work.
      const untouched = !editor.pending
      const changes = name === 'update_document' ? (input.changes as Record<string, unknown>) : {}
      const statusOnly = name === 'update_document' && Object.keys(changes).every((k) => k === 'status' || changes[k] === undefined)
      if (doc.issuedAt && !statusOnly && !editor.state.unlocked)
        throw new ActionError(`${docName(doc)} ist ausgestellt – den Inhalt ändern nur Administratoren nach „Trotzdem bearbeiten“ im Beleg.`)

      // What the plan needs from the server.
      const ctx: PlanContext = { newId: deps.newId, today: deps.today(), selectedId: editor.state.selectedId }
      if (name === 'insert_article') {
        const { supplierId, articleNo } = input as unknown as { supplierId: string; articleNo: string }
        ctx.article = await deps.api.get<Article>('/api/catalog/article', { supplierId, articleNo })
      }
      if (name === 'copy_items') ctx.source = (await deps.api.get<DocumentResult>(`/api/documents/${enc(input.sourceDocumentId as string)}`)).document
      if (name === 'update_document') {
        const c = changes as { customerId?: string; siteId?: string | null }
        if (c.customerId) ctx.customer = await deps.api.get<Customer>(`/api/customers/${enc(c.customerId)}`)
        if (c.siteId) {
          const customerId = c.customerId ?? editor.state.draft.customerId
          if (!customerId) throw new ActionError('Der Beleg hat keinen Kunden – zuerst einen Kunden wählen.')
          ctx.site = (await deps.api.get<{ items: Site[] }>(`/api/customers/${enc(customerId)}/sites`)).items.find((s) => s.id === c.siteId) ?? null
          if (!ctx.site) throw new ActionError('Diesen Standort gibt es beim Kunden nicht.')
        }
      }

      // Show it where it happens, save pending edits first, then one undo step.
      deps.openTab({ page: 'document', id: documentId })
      if (!(await editor.flush())) throw new ActionError('Die offenen Änderungen am Beleg konnten nicht gespeichert werden – bitte zuerst im Editor speichern.')
      const prior = editor.state.draft
      const plan = planEditorAction(name, input, prior, ctx)
      const marked = Object.keys(plan.marks)
      const added = marked.filter((id) => plan.marks[id] === 'added')
      editor.edit(() => plan.draft, added.length ? { select: added.at(-1)! } : {})
      const step = editor.state.past.length
      deps.flash([
        ...marked.map((id) => `[data-editor="${documentId}"] [data-line-id="${CSS.escape(id)}"]`),
        ...Object.keys(changes)
          .filter((k) => changes[k] !== undefined)
          .map((k) => headerSelector(documentId, k)),
      ])
      const saved = await editor.flush()
      const { draft, base } = editor.state
      const onlyThisAction = untouched && saved && base.version === doc.version + 1 && editor.state.past.at(-1) === prior
      const totals = calculateDocumentTotals({ items: draft.items, vatRate: draft.vatRate, discountPercent: draft.discountPercent, reverseCharge: draft.reverseCharge })
      return {
        outcome: {
          status: 'executed',
          summary: `${(plan.headline ?? plan.summary[0] ?? 'Geändert').replace(/\*\*/g, '').replace(/:$/, '')} – ${docName(doc)}${saved ? '' : ` (noch nicht gespeichert: ${editor.state.error?.message ?? 'Fehler'})`}.`,
          documentId,
          saved,
          details: plan.summary.map((l) => l.replace(/\*\*/g, '')),
          lines: outlineOf(draft.items, marked),
          netTotal: formatMoney(totals.netCents),
          grossTotal: formatMoney(totals.grossCents),
          ...(plan.warnings.length ? { warnings: plan.warnings } : {}),
          checks: checkMessages(editor.state.serverChecks),
        },
        ...(onlyThisAction ? { touched: { id: documentId, before: doc.version, after: base.version } } : {}),
        undo: {
          async run() {
            const current = deps.getEditor(documentId)
            const s = current?.state
            // Only while this action is still the newest step of the editor (the editor's own Strg Z does the same).
            if (s?.base.issuedAt && !doc.issuedAt) throw new ActionError(`${docName(s.base)} ist inzwischen ausgestellt – nicht mehr rückgängig zu machen.`)
            if (!current || !s || s.past.length !== step || s.past[step - 1] !== prior)
              throw new ActionError(`${docName(doc)} wurde danach weiter geändert – im Beleg mit Strg Z schrittweise zurück.`)
            deps.openTab({ page: 'document', id: documentId })
            current.undo()
            await current.flush()
            return `Zurückgenommen (${docName(doc)}).`
          },
        },
      }
    },
  }
}

/**
 * Whether a record created in this chat is still only this chat's work, so deleting it again just takes that step back
 * (no card). `stamp`: its state after the chat's last action on it. Anything else – issued, changed by someone, a
 * customer that meanwhile has documents, sites or files, not loadable – is false: the card is shown.
 */
export async function stillAsCreated(name: AssistantActionName, raw: unknown, stamp: Stamp | undefined, deps: ActionDeps = defaultActionDeps()): Promise<boolean> {
  if (stamp === undefined) return false
  try {
    switch (name) {
      case 'delete_document': {
        const { documentId } = parseActionInput(name, raw)
        if (deps.getEditor(documentId)?.pending) return false
        const [{ document }, files] = await Promise.all([
          deps.api.get<DocumentResult>(`/api/documents/${enc(documentId)}`),
          deps.api.get<{ items: unknown[] }>(`/api/documents/${enc(documentId)}/files`),
        ])
        return document.issuedAt === null && document.version === stamp && files.items.length === 0
      }
      case 'delete_customer': {
        const { customerId } = parseActionInput(name, raw)
        const now = await deps.api.get<CustomerOverview>(`/api/customers/${enc(customerId)}/overview`)
        return now.customer.updatedAt === stamp && now.offers.count === 0 && now.invoices.count === 0 && now.sites.length === 0 && now.fileCount === 0
      }
      case 'delete_site': {
        const { customerId, siteId } = parseActionInput(name, raw)
        const { items } = await deps.api.get<{ items: Site[] }>(`/api/customers/${enc(customerId)}/sites`)
        return items.find((s) => s.id === siteId)?.updatedAt === stamp
      }
      default:
        return false
    }
  } catch {
    return false
  }
}

/** For the tool result after a failure (German message, ApiError details). */
export function failure(error: unknown): ActionOutcome {
  const message = error instanceof ActionError ? error.message : errorMessage(error)
  const checks = isApiError(error) && error.checks.length ? ` (${error.checks.map((c) => c.message).join(' ')})` : ''
  return { status: 'failed', error: message + checks }
}

export { ActionError }
