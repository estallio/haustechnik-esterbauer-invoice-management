// State of one open document editor: saved version (`base`), local edits (`draft`), undo/redo, autosave with
// optimistic `version`, conflicts. Lives outside React (one controller per document id), so switching tabs never loses
// unsaved changes and autosave keeps running for tabs that are not shown.
import type { QueryClient } from '@tanstack/react-query'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { StoreApi } from 'zustand/vanilla'
import { api, isApiError } from '@/api/client'
import { qk } from '@/api/queries'
import type { Check, DocumentResult, DocumentUpdateInput, StoredDocument } from '@/api/types'
import { errorMessage } from '@/lib/errors'
import { workspaceStore } from '@/workspace/store'
import { draftPatch, toDraft } from './model'
import type { Draft } from './model'

export const AUTOSAVE_MS = 1500
const HISTORY_LIMIT = 100
/** Keystrokes in the same field within this time are one undo step. */
const COALESCE_MS = 1200

export type SaveError =
  /** Someone else saved a newer version (409 `version_conflict`). */
  | { kind: 'conflict'; message: string }
  /** Renumbering an issued invoice needs a confirmation (409 `confirmation_required`). */
  | { kind: 'confirm'; message: string; checks: Check[] }
  | { kind: 'failed'; message: string }

export interface EditorState {
  id: string
  base: StoredDocument
  draft: Draft
  /** Local changes that are not saved yet. */
  dirty: boolean
  saving: boolean
  /** Time of the last successful save (ms). */
  savedAt: number | null
  error: SaveError | null
  /** Checks of the last saved version (number checks need the server). */
  serverChecks: Check[]
  past: Draft[]
  future: Draft[]
  /** Selected group/position/alternative. */
  selectedId: string | null
  /** Line to focus once it is rendered (consumed by the UI). */
  focusId: string | null
  collapsed: Record<string, true>
  /** Show purchase price, supplier and markup (internal). */
  showPurchase: boolean
  /** Second row of header fields. */
  showMore: boolean
  /** Issued document opened for editing anyway (admins). */
  unlocked: boolean
}

export interface EditorDeps {
  patch(id: string, body: DocumentUpdateInput): Promise<DocumentResult>
  load(id: string): Promise<DocumentResult>
  onSaved?(result: DocumentResult): void
  autosaveMs?: number
}

export interface EditOptions {
  /** Same key within a short time = one undo step (typing in one field). */
  key?: string
  select?: string | null
  focus?: string | null
}

const isDirty = (base: StoredDocument, draft: Draft) => Object.keys(draftPatch(toDraft(base), draft)).length > 0

export class EditorController {
  readonly id: string
  readonly store: StoreApi<EditorState>
  private readonly deps: EditorDeps
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastKey: string | null = null
  private lastAt = 0
  private inFlight: Promise<boolean> | null = null
  private disposed = false

  constructor(result: DocumentResult, deps: EditorDeps) {
    this.id = result.document.id
    this.deps = deps
    this.store = createStore<EditorState>()(() => ({
      id: result.document.id,
      base: result.document,
      draft: toDraft(result.document),
      dirty: false,
      saving: false,
      savedAt: null,
      error: null,
      serverChecks: result.checks,
      past: [],
      future: [],
      selectedId: null,
      focusId: null,
      collapsed: {},
      showPurchase: false,
      showMore: false,
      unlocked: false,
    }))
  }

  get state(): EditorState {
    return this.store.getState()
  }

  private set(patch: Partial<EditorState>) {
    this.store.setState(patch)
  }

  /** Applies a change to the draft (with undo history) and schedules the autosave. */
  edit(recipe: (draft: Draft) => Draft, options: EditOptions = {}): void {
    const s = this.state
    const next = recipe(s.draft)
    if (next === s.draft) return
    const now = Date.now()
    const coalesce = options.key !== undefined && options.key === this.lastKey && now - this.lastAt < COALESCE_MS
    this.lastKey = options.key ?? null
    this.lastAt = now
    this.set({
      draft: next,
      dirty: isDirty(s.base, next),
      past: coalesce ? s.past : [...s.past, s.draft].slice(-HISTORY_LIMIT),
      future: [],
      ...(s.error?.kind === 'failed' ? { error: null } : {}),
      ...(options.select !== undefined ? { selectedId: options.select } : {}),
      ...(options.focus !== undefined ? { focusId: options.focus } : {}),
    })
    this.scheduleSave()
  }

  undo(): void {
    const s = this.state
    const previous = s.past[s.past.length - 1]
    if (!previous) return
    this.lastKey = null
    this.set({ draft: previous, past: s.past.slice(0, -1), future: [s.draft, ...s.future], dirty: isDirty(s.base, previous) })
    this.scheduleSave()
  }

  redo(): void {
    const s = this.state
    const next = s.future[0]
    if (!next) return
    this.lastKey = null
    this.set({ draft: next, past: [...s.past, s.draft], future: s.future.slice(1), dirty: isDirty(s.base, next) })
    this.scheduleSave()
  }

  select(id: string | null): void {
    if (this.state.selectedId !== id) this.set({ selectedId: id })
  }

  focused(): void {
    if (this.state.focusId !== null) this.set({ focusId: null })
  }

  toggleCollapsed(groupId: string): void {
    const collapsed = { ...this.state.collapsed }
    if (collapsed[groupId]) delete collapsed[groupId]
    else collapsed[groupId] = true
    this.set({ collapsed })
  }

  setCollapsedAll(groupIds: string[], collapsed: boolean): void {
    this.set({ collapsed: collapsed ? Object.fromEntries(groupIds.map((id) => [id, true as const])) : {} })
  }

  setView(patch: Partial<Pick<EditorState, 'showPurchase' | 'showMore' | 'unlocked'>>): void {
    this.set(patch)
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private scheduleSave() {
    this.clearTimer()
    const s = this.state
    if (this.disposed || !s.dirty || s.error?.kind === 'conflict' || s.error?.kind === 'confirm') return
    this.timer = setTimeout(() => void this.save(), this.deps.autosaveMs ?? AUTOSAVE_MS)
  }

  /** Saves the local changes now (PATCH with the saved `version`). Returns true if everything is saved. */
  async save(options: { confirm?: boolean } = {}): Promise<boolean> {
    this.clearTimer()
    if (this.inFlight) {
      await this.inFlight
      return this.state.dirty ? this.save(options) : true
    }
    const s = this.state
    const patch = draftPatch(toDraft(s.base), s.draft)
    if (Object.keys(patch).length === 0) {
      if (s.dirty) this.set({ dirty: false })
      return true
    }
    const sent = s.draft
    this.set({ saving: true })
    const run = (async () => {
      try {
        const result = await this.deps.patch(this.id, { ...patch, version: s.base.version, ...(options.confirm ? { confirm: true } : {}) })
        const now = this.state
        // Unchanged since sending: take the server's version (normalised); otherwise keep editing on top of it.
        const draft = now.draft === sent ? toDraft(result.document) : now.draft
        this.set({
          base: result.document,
          draft,
          dirty: isDirty(result.document, draft),
          saving: false,
          savedAt: Date.now(),
          error: null,
          serverChecks: result.checks,
        })
        this.deps.onSaved?.(result)
        return true
      } catch (error) {
        let saveError: SaveError
        if (isApiError(error) && error.code === 'version_conflict') saveError = { kind: 'conflict', message: error.message }
        else if (isApiError(error) && error.code === 'confirmation_required')
          saveError = { kind: 'confirm', message: error.message, checks: error.checks }
        else saveError = { kind: 'failed', message: errorMessage(error) }
        this.set({ saving: false, error: saveError })
        return false
      }
    })()
    this.inFlight = run
    const ok = await run
    this.inFlight = null
    if (ok) this.scheduleSave()
    return ok && !this.state.dirty
  }

  /** Saves pending changes immediately (before issuing, converting, closing the tab). */
  async flush(): Promise<boolean> {
    if (this.inFlight) await this.inFlight
    if (!this.state.dirty) return true
    return this.save()
  }

  /** Conflict: discard the local changes and load the latest version (undo brings them back). */
  async reload(): Promise<void> {
    this.clearTimer()
    const latest = await this.deps.load(this.id)
    const s = this.state
    const draft = toDraft(latest.document)
    this.set({
      base: latest.document,
      draft,
      dirty: false,
      error: null,
      serverChecks: latest.checks,
      past: s.dirty ? [...s.past, s.draft].slice(-HISTORY_LIMIT) : s.past,
      future: [],
    })
  }

  /** Conflict: my changed fields win over the latest version, everything else is taken from it. */
  async overwrite(): Promise<boolean> {
    this.clearTimer()
    const latest = await this.deps.load(this.id)
    const s = this.state
    const mine = draftPatch(toDraft(s.base), s.draft)
    const draft = { ...toDraft(latest.document), ...mine } as Draft
    this.set({ base: latest.document, draft, dirty: isDirty(latest.document, draft), error: null, serverChecks: latest.checks })
    return this.save()
  }

  /** Renumbering an issued invoice: confirmed (admins) or rejected (back to the saved number). */
  async resolveConfirm(confirm: boolean): Promise<boolean> {
    if (confirm) {
      this.set({ error: null })
      return this.save({ confirm: true })
    }
    const s = this.state
    this.edit((d) => ({ ...d, number: s.base.number }))
    this.set({ error: null })
    this.scheduleSave()
    return true
  }

  /** A newer version from elsewhere (issue, status change in the list): taken over if there are no local changes. */
  adopt(result: DocumentResult): void {
    const s = this.state
    if (result.document.version < s.base.version) return
    if (s.dirty || s.saving) {
      if (result.document.version > s.base.version) this.set({ base: result.document, dirty: isDirty(result.document, s.draft) })
      return
    }
    this.set({ base: result.document, draft: toDraft(result.document), dirty: false, serverChecks: result.checks })
  }

  dispose(): void {
    this.disposed = true
    this.clearTimer()
  }
}

export function useEditorState<T>(editor: EditorController, selector: (state: EditorState) => T): T {
  return useStore(editor.store, selector)
}

// ---------- Registry ----------

const editors = new Map<string, EditorController>()
let queryClient: QueryClient | null = null
const listeners = new Set<() => void>()

function defaultDeps(): EditorDeps {
  return {
    patch: (id, body) => api.patch<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`, body),
    load: (id) => api.get<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`),
    onSaved: (result) => {
      if (!queryClient) return
      queryClient.setQueryData(qk.documents.detail(result.document.id), result)
      void queryClient.invalidateQueries({
        queryKey: qk.documents.all,
        predicate: (q) => !(q.queryKey[1] === 'detail' && q.queryKey[2] === result.document.id),
      })
      void queryClient.invalidateQueries({ queryKey: qk.customers.all })
    },
  }
}

/** Called once at startup: query cache for saved documents, tab „dirty“ markers, cleanup of closed tabs. */
export function configureEditors(client: QueryClient): void {
  queryClient = client
  workspaceStore.subscribe((state) => {
    const open = new Set(state.tabs.filter((t) => t.target.page === 'document').map((t) => (t.target as { id: string }).id))
    for (const [id, editor] of editors) {
      if (open.has(id)) continue
      editors.delete(id)
      // A closed tab never loses changes: save them, then forget the editor.
      void editor.flush().finally(() => editor.dispose())
      notify()
    }
  })
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', (event) => {
      if ([...editors.values()].some((e) => e.state.dirty || e.state.saving)) event.preventDefault()
    })
    // Switching to another app/window: save right away instead of waiting for the autosave delay.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') for (const editor of editors.values()) if (editor.state.dirty) void editor.flush()
    })
  }
}

/** Deferred: editors are created while a tab renders; subscribers update afterwards. */
function notify() {
  queueMicrotask(() => {
    for (const listener of listeners) listener()
  })
}

export function subscribeEditors(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const getEditor = (id: string): EditorController | undefined => editors.get(id)

/** The editor of a loaded document (created on first use). */
export function editorFor(result: DocumentResult, deps: EditorDeps = defaultDeps()): EditorController {
  const existing = editors.get(result.document.id)
  if (existing) return existing
  const editor = new EditorController(result, deps)
  editors.set(editor.id, editor)
  // Tab marker: unsaved or saving.
  let last = false
  editor.store.subscribe((s) => {
    const dirty = s.dirty || s.saving
    if (dirty === last) return
    last = dirty
    const ws = workspaceStore.getState()
    for (const tab of ws.tabs) if (tab.target.page === 'document' && tab.target.id === editor.id) ws.setDirty(tab.id, dirty)
  })
  notify()
  return editor
}

/** Editor of a document that may not have been shown yet (loads it). */
export async function ensureEditor(id: string): Promise<EditorController> {
  const existing = editors.get(id)
  if (existing) return existing
  const result = queryClient
    ? await queryClient.fetchQuery({
        queryKey: qk.documents.detail(id),
        queryFn: () => api.get<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`),
      })
    : await api.get<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`)
  return editorFor(result)
}

/** For tests. */
export function resetEditors(): void {
  for (const editor of editors.values()) editor.dispose()
  editors.clear()
}
