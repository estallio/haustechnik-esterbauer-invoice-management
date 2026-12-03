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
import { ActionError, failure, prepareAction, requiresConfirmation } from './actions'
import type { ActionDeps, PreparedAction, Proposal, Undo } from './actions'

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

interface Internal {
  respond: (output: unknown) => void
  prepared?: PreparedAction
  undo?: Undo
}

interface PendingState {
  entries: Record<string, PendingEntry>
}

export const pendingStore = createStore<PendingState>()(() => ({ entries: {} }))
const internals = new Map<string, Internal>()
/** Records created in this conversation: deleting them again needs no confirmation card. */
const createdInChat = new Set<string>()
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

function finish(id: string, outcome: ActionOutcome | AskUserOutcome, undo?: Undo): void {
  const e = entry(id)
  const internal = internals.get(id)
  if (!e || !internal || e.phase === 'done') return
  internal.undo = undo
  if ('status' in outcome && outcome.status === 'executed') {
    for (const key of ['customerId', 'documentId', 'siteId'] as const) {
      const value = (outcome as Record<string, unknown>)[key]
      if (typeof value === 'string' && /^create_|duplicate_|convert_/.test(e.name)) createdInChat.add(value)
    }
  }
  update(id, { phase: 'done', outcome, ...(undo ? { undo: { state: 'available' } } : {}) })
  internal.respond(outcome)
}

/** Deleting something that was created in this conversation is just taking that step back: no card. */
function needsConfirmation(name: AssistantActionName, input: unknown): boolean {
  if (!requiresConfirmation(name)) return false
  const target = input as { documentId?: string; customerId?: string; siteId?: string }
  if (name === 'delete_document' && target.documentId && createdInChat.has(target.documentId)) return false
  if (name === 'delete_customer' && target.customerId && createdInChat.has(target.customerId)) return false
  if (name === 'delete_site' && target.siteId && createdInChat.has(target.siteId)) return false
  return true
}

async function execute(id: string): Promise<void> {
  const internal = internals.get(id)
  if (!internal?.prepared || entry(id)?.phase === 'done') return
  update(id, { phase: 'running' })
  try {
    const { outcome, undo } = await internal.prepared.execute()
    finish(id, outcome, undo)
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

export const pending = {
  /** A client tool call of the model (question or action). */
  register(id: string, name: string, input: unknown, respond: (output: unknown) => void): void {
    if (internals.has(id)) return
    internals.set(id, { respond })
    if (!isAssistantAction(name)) {
      pendingStore.setState((s) => ({ entries: { ...s.entries, [id]: { id, name, kind: 'ask', mode: 'confirm', input, phase: 'ready' } } }))
      return
    }
    const mode = needsConfirmation(name, input) ? 'confirm' : 'direct'
    pendingStore.setState((s) => ({ entries: { ...s.entries, [id]: { id, name, kind: 'action', mode, input, phase: mode === 'direct' ? 'running' : 'preparing' } } }))
    if (mode === 'direct') queue = queue.then(() => runAction(id, name, input))
    else void runAction(id, name, input)
  },

  /** „Ausführen“ on a confirmation card. */
  async accept(id: string): Promise<void> {
    const e = entry(id)
    if (!e || e.phase !== 'ready' || e.kind !== 'action' || e.proposal?.blocked) return
    await execute(id)
  },

  /** „Abbrechen“ (card) or „Überspringen“ (question). */
  reject(id: string, reason?: string): void {
    const e = entry(id)
    if (!e || e.phase === 'done' || e.phase === 'running') return
    if (e.kind === 'ask') finish(id, { status: 'cancelled' })
    else finish(id, { status: 'rejected', summary: reason ?? 'Vom Benutzer abgebrochen.' })
  },

  /** The user types/speaks something else while a confirmation card is open. */
  requestChange(id: string, message: string): void {
    const e = entry(id)
    if (!e || e.kind !== 'action' || e.phase === 'done' || e.phase === 'running') return
    finish(id, { status: 'change_requested', summary: 'Nicht ausgeführt – der Benutzer hat stattdessen etwas gesagt.', userMessage: message })
  },

  /** Answer to a question (button, text or voice). */
  answer(id: string, answer: string, via: 'choice' | 'text' = 'text'): void {
    const e = entry(id)
    if (!e || e.kind !== 'ask' || e.phase === 'done') return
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

  /** Notes for the next request (and forgets them). */
  takeNotes(): string[] {
    const out = notes
    notes = []
    return out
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
