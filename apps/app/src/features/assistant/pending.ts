// The assistant's client tool calls that involve the user: questions (`ask_user`) and actions. A plain zustand store
// outside React: the chat registers a tool call here (`onToolCall`), the chat cards render from it, and the answer /
// outcome goes back to the model through `respond` (AI SDK `addToolOutput`).
// - Actions run directly as the user (one after the other) and keep an undo for „Rückgängig“ in the chat.
// - Actions with `requiresConfirmation` (issue, delete what existed before the conversation) wait on an approval card.
import { isAssistantAction } from '@hte/shared'
import type { ActionOutcome, AskUserOutcome, AssistantActionName } from '@hte/shared'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { errorMessage } from '@/lib/errors'
import { ActionError, failure, prepareAction, requiresConfirmation, stillAsCreated } from './actions'
import type { ActionDeps, ExecResult, PreparedAction, Proposal, Stamp, Undo } from './actions'

export type Phase = 'preparing' | 'ready' | 'running' | 'done'

export interface PendingEntry {
  id: string
  name: string
  kind: 'ask' | 'action'
  /** `confirm`: waits for „Ausführen“ on a card; `direct`: runs right away. */
  mode: 'direct' | 'confirm'
  input: unknown
  phase: Phase
  /** Card of a confirmed action. */
  proposal?: Proposal
  outcome?: ActionOutcome | AskUserOutcome
  /** „Rückgängig“ in the chat. */
  undo?: { state: 'available' | 'running' | 'done' | 'failed'; message?: string }
}

/** `byUser`: the user decided (answer, card) – not a result the app produced by itself. */
export type Respond = (output: unknown, byUser: boolean) => void

interface Internal {
  respond: Respond
  byUser?: boolean
  prepared?: PreparedAction
  undo?: Undo
}

interface PendingState {
  entries: Record<string, PendingEntry>
}

export const pendingStore = createStore<PendingState>()(() => ({ entries: {} }))
const internals = new Map<string, Internal>()
/**
 * Which id in the result of an action is a record it created. Explicit, because results also name records that existed
 * before (`create_site` → customerId, `duplicate_item` → documentId).
 */
const CREATED_ID: Partial<Record<AssistantActionName, 'customerId' | 'siteId' | 'documentId'>> = {
  create_customer: 'customerId',
  create_site: 'siteId',
  create_document: 'documentId',
  duplicate_document: 'documentId',
  convert_offer_to_invoice: 'documentId',
}
const DELETED_ID: Partial<Record<AssistantActionName, 'customerId' | 'siteId' | 'documentId'>> = {
  delete_customer: 'customerId',
  delete_site: 'siteId',
  delete_document: 'documentId',
}
/** Records created in this conversation, with their state after its last action on them (see `stillAsCreated`). */
const createdInChat = new Map<string, Stamp | undefined>()
/** What the user did with the assistant's actions since the last request (sent along as `activeView.notes`). */
let notes: string[] = []
/** Direct actions run one after the other (several edits of one document must not race). */
let queue: Promise<void> = Promise.resolve()
let depsOverride: ActionDeps | undefined

/** Tests: replace the executor's dependencies. */
export function setActionDeps(deps: ActionDeps | undefined): void {
  depsOverride = deps
}

const update = (id: string, patch: Partial<PendingEntry>) =>
  pendingStore.setState((s) => (s.entries[id] ? { entries: { ...s.entries, [id]: { ...s.entries[id]!, ...patch } } } : s))

const entry = (id: string) => pendingStore.getState().entries[id]

function finish(id: string, outcome: ActionOutcome | AskUserOutcome, { undo, touched }: Pick<ExecResult, 'undo' | 'touched'> = {}): void {
  const e = entry(id)
  const internal = internals.get(id)
  if (!e || !internal || e.phase === 'done') return
  internal.undo = undo
  if ('status' in outcome && outcome.status === 'executed') {
    const key = CREATED_ID[e.name as AssistantActionName]
    const created = key && (outcome as Record<string, unknown>)[key]
    if (typeof created === 'string') createdInChat.set(created, touched?.id === created ? touched.after : undefined)
    // The chat's own change of its record: only when nobody else changed it in between.
    else if (touched && createdInChat.has(touched.id) && createdInChat.get(touched.id) === touched.before) createdInChat.set(touched.id, touched.after)
  }
  update(id, { phase: 'done', outcome, ...(undo ? { undo: { state: 'available' } } : {}) })
  internal.respond(outcome, internal.byUser === true)
}

/** The record created in this conversation that this action deletes, if any. */
function createdTarget(name: AssistantActionName, input: unknown): string | undefined {
  const key = DELETED_ID[name]
  const target = key && (input as Record<string, unknown> | null | undefined)?.[key]
  return typeof target === 'string' && createdInChat.has(target) ? target : undefined
}

/**
 * Deleting something this conversation created is just taking that step back: no card, as long as nobody else worked on
 * it. Checked when its turn comes (after the actions before it).
 */
async function runDelete(id: string, name: AssistantActionName, input: unknown, target: string): Promise<void> {
  if (await stillAsCreated(name, input, createdInChat.get(target), depsOverride)) {
    if (entry(id)?.phase !== 'preparing') return
    update(id, { mode: 'direct', phase: 'running' })
  }
  await runAction(id, name, input)
}

async function execute(id: string): Promise<void> {
  const internal = internals.get(id)
  if (!internal?.prepared || entry(id)?.phase === 'done') return
  update(id, { phase: 'running' })
  try {
    const { outcome, undo, touched } = await internal.prepared.execute()
    finish(id, outcome, { undo, touched })
  } catch (error) {
    finish(id, failure(error))
  }
}

async function runAction(id: string, name: AssistantActionName, input: unknown): Promise<void> {
  const internal = internals.get(id)
  if (!internal) return
  try {
    internal.prepared = await prepareAction(name, input, depsOverride)
  } catch (error) {
    // Invalid input (unknown position, wrong values): straight back to the model, it corrects itself.
    finish(id, failure(error))
    return
  }
  if (entry(id)?.mode === 'confirm') update(id, { phase: 'ready', proposal: internal.prepared.proposal })
  else await execute(id)
}

const decided = (id: string) => {
  const internal = internals.get(id)
  if (internal) internal.byUser = true
}

export const pending = {
  /** A client tool call of the model (question or action). */
  register(id: string, name: string, input: unknown, respond: Respond): void {
    if (internals.has(id)) return
    internals.set(id, { respond })
    if (!isAssistantAction(name)) {
      pendingStore.setState((s) => ({ entries: { ...s.entries, [id]: { id, name, kind: 'ask', mode: 'confirm', input, phase: 'ready' } } }))
      return
    }
    const mode = requiresConfirmation(name) ? 'confirm' : 'direct'
    const target = mode === 'confirm' ? createdTarget(name, input) : undefined
    pendingStore.setState((s) => ({ entries: { ...s.entries, [id]: { id, name, kind: 'action', mode, input, phase: mode === 'direct' ? 'running' : 'preparing' } } }))
    if (mode === 'direct') queue = queue.then(() => runAction(id, name, input))
    else if (target) queue = queue.then(() => runDelete(id, name, input, target))
    else void runAction(id, name, input)
  },

  /** „Ausführen“ on a confirmation card. */
  async accept(id: string): Promise<void> {
    const e = entry(id)
    if (!e || e.phase !== 'ready' || e.kind !== 'action' || e.proposal?.blocked) return
    decided(id)
    await execute(id)
  },

  /** „Abbrechen“ (card) or „Überspringen“ (question). */
  reject(id: string, reason?: string): void {
    const e = entry(id)
    if (!e || e.phase === 'done' || e.phase === 'running') return
    decided(id)
    if (e.kind === 'ask') finish(id, { status: 'cancelled' })
    else finish(id, { status: 'rejected', summary: reason ?? 'Vom Benutzer abgebrochen.' })
  },

  /** The user types/speaks something else while a confirmation card is open. */
  requestChange(id: string, message: string): void {
    const e = entry(id)
    if (!e || e.kind !== 'action' || e.phase === 'done' || e.phase === 'running') return
    decided(id)
    finish(id, { status: 'change_requested', summary: 'Nicht ausgeführt – der Benutzer hat stattdessen etwas gesagt.', userMessage: message })
  },

  /** Answer to a question (button, text or voice). */
  answer(id: string, answer: string, via: 'choice' | 'text' = 'text'): void {
    const e = entry(id)
    if (!e || e.kind !== 'ask' || e.phase === 'done') return
    decided(id)
    finish(id, { answer, via })
  },

  /** „Rückgängig“ in the chat. */
  async undo(id: string): Promise<void> {
    const e = entry(id)
    const internal = internals.get(id)
    if (!e?.undo || e.undo.state !== 'available' || !internal?.undo) return
    update(id, { undo: { state: 'running' } })
    try {
      const message = await internal.undo.run()
      update(id, { undo: { state: 'done', message } })
      notes.push(`Rückgängig gemacht: ${(e.outcome as { summary?: string } | undefined)?.summary ?? e.name} → ${message}`)
    } catch (error) {
      const message = error instanceof ActionError ? error.message : errorMessage(error)
      update(id, { undo: { state: 'failed', message } })
    }
  },

  /**
   * Text from the composer while something waits: answers the open question, or cancels an open confirmation card
   * with the text as change request. Returns false if nothing was waiting (the text is a normal message then).
   */
  routeText(text: string): boolean {
    const open = Object.values(pendingStore.getState().entries).filter((e) => e.phase === 'ready' || (e.phase === 'preparing' && e.mode === 'confirm'))
    if (open.length === 0) return false
    for (const e of open) {
      if (e.kind === 'ask') pending.answer(e.id, text, 'text')
      else pending.requestChange(e.id, text)
    }
    return true
  },

  /** Notes for the next request. They stay until a request with them succeeded (`ackNotes`). */
  notes(): readonly string[] {
    return notes
  },

  /** The oldest `count` notes reached the model. */
  ackNotes(count: number): void {
    notes = notes.slice(count)
  },

  /** „Neuer Chat“: drops everything open. */
  clear(): void {
    internals.clear()
    createdInChat.clear()
    notes = []
    pendingStore.setState({ entries: {} })
  },

  get(id: string): PendingEntry | undefined {
    return entry(id)
  },
}

/** A question or a confirmation card waits for the user. */
export const isAwaiting = (state: PendingState) => Object.values(state.entries).some((e) => e.phase === 'ready')

export function usePending<T>(selector: (state: PendingState) => T): T {
  return useStore(pendingStore, selector)
}
