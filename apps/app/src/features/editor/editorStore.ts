// State of one open document editor: saved version (`base`), local edits (`draft`), undo/redo, autosave with
// optimistic `version`, conflicts. Lives outside React (one controller per document id), so switching tabs never loses
// unsaved changes and autosave keeps running for tabs that are not shown.
import type { QueryClient } from '@tanstack/react-query'
import { useStore } from 'zustand'
import { toast } from 'sonner'
import { createStore } from 'zustand/vanilla'
import type { StoreApi } from 'zustand/vanilla'
import { api, isApiError } from '@/api/client'
import { qk } from '@/api/queries'
import type { Check, DocumentResult, DocumentUpdateInput, Me, StoredDocument } from '@/api/types'
import { errorMessage } from '@/lib/errors'
import { clearFormDraft, customerFormKey, hasUnsavedForms, isFormDirty, resetFormDrafts } from '@/workspace/formDrafts'
import { HOME_TAB_ID, workspaceStore } from '@/workspace/store'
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

const differs = (a: Draft, b: Draft) => Object.keys(draftPatch(a, b)).length > 0
const isDirty = (base: StoredDocument, draft: Draft) => differs(toDraft(base), draft)
/** A failed save is tried again after the next change – or is settled when the change is taken back. */
const withoutFailure = (error: SaveError | null) => (error?.kind === 'failed' ? null : error)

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
    if (!differs(s.draft, next)) {
      // Nothing changed (e.g. a field left without typing): no undo step, and what was undone can still be redone.
      if (options.select !== undefined) this.select(options.select)
      if (options.focus !== undefined) this.set({ focusId: options.focus })
      return
    }
    const now = Date.now()
    const coalesce = options.key !== undefined && options.key === this.lastKey && now - this.lastAt < COALESCE_MS
    this.lastKey = options.key ?? null
    this.lastAt = now
    this.set({
      draft: next,
      dirty: isDirty(s.base, next),
      past: coalesce ? s.past : [...s.past, s.draft].slice(-HISTORY_LIMIT),
      future: [],
      error: withoutFailure(s.error),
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
    this.set({
      draft: previous,
      past: s.past.slice(0, -1),
      future: [s.draft, ...s.future],
      dirty: isDirty(s.base, previous),
      error: withoutFailure(s.error),
    })
    this.scheduleSave()
  }

  redo(): void {
    const s = this.state
    const next = s.future[0]
    if (!next) return
    this.lastKey = null
    this.set({
      draft: next,
      past: [...s.past, s.draft],
      future: s.future.slice(1),
      dirty: isDirty(s.base, next),
      error: withoutFailure(s.error),
    })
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
      if (s.dirty || s.error?.kind === 'failed') this.set({ dirty: false, error: withoutFailure(s.error) })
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

  /**
   * Saves pending changes immediately (before issuing, converting, closing the tab). Returns false if they could not be
   * saved – also while a conflict or a confirmation is open (that needs a decision in the editor, not another try).
   */
  async flush(): Promise<boolean> {
    if (this.inFlight) await this.inFlight
    if (!this.state.dirty) return true
    const kind = this.state.error?.kind
    if (kind === 'conflict' || kind === 'confirm') return false
    return this.save()
  }

  /** Unsaved, saving or not saved because of an error. */
  get pending(): boolean {
    const s = this.state
    return s.dirty || s.saving || s.error !== null
  }

  /** Throws the local changes away (closing a tab with „Verwerfen“). */
  discard(): void {
    this.clearTimer()
    const s = this.state
    this.set({ draft: toDraft(s.base), dirty: false, error: null, past: [], future: [] })
  }

  /**
   * Conflict: discard the local changes and load the latest version. Undo brings my changed fields back on top of it;
   * older undo steps are dropped – they are whole drafts and would silently revert the other change as well.
   */
  async reload(): Promise<void> {
    this.clearTimer()
    const latest = await this.deps.load(this.id)
    const s = this.state
    const draft = toDraft(latest.document)
    const mine: Draft = { ...draft, ...(draftPatch(toDraft(s.base), s.draft) as Partial<Draft>) }
    this.lastKey = null
    this.set({
      base: latest.document,
      draft,
      dirty: false,
      error: null,
      serverChecks: latest.checks,
      past: differs(draft, mine) ? [mine] : [],
      future: [],
    })
  }

  /** Conflict: my changed fields win over the latest version, everything else is taken from it (undo: only mine go). */
  async overwrite(): Promise<boolean> {
    this.clearTimer()
    const latest = await this.deps.load(this.id)
    const s = this.state
    const theirs = toDraft(latest.document)
    const draft: Draft = { ...theirs, ...(draftPatch(toDraft(s.base), s.draft) as Partial<Draft>) }
    const dirty = differs(theirs, draft)
    this.lastKey = null
    this.set({ base: latest.document, draft, dirty, error: null, serverChecks: latest.checks, past: dirty ? [theirs] : [], future: [] })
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

  /**
   * A newer version from elsewhere (issue, status change in the list): taken over only if there are no local changes.
   * With local changes `base` stays where it is – the next save then fails with a version conflict and the conflict
   * dialog lets the user decide. (Moving `base` forward would make the next PATCH silently overwrite the other
   * change with the stale values of the draft.) The undo steps are whole drafts of the older version, so they go: undoing
   * must not revert a status, date or number set elsewhere.
   */
  adopt(result: DocumentResult): void {
    const s = this.state
    if (result.document.version < s.base.version) return
    if (s.dirty || s.saving || s.error !== null) return
    const newer = result.document.version > s.base.version
    if (newer) this.lastKey = null
    this.set({
      base: result.document,
      draft: toDraft(result.document),
      dirty: false,
      serverChecks: result.checks,
      ...(newer ? { past: [], future: [] } : {}),
    })
  }

  /**
   * Loads the latest version and takes it over (see `adopt`), e.g. after a failed issue: the server may have moved the
   * version on although nobody edited the document. Not reachable: nothing happens, the next save reports it.
   */
  async refresh(): Promise<void> {
    const latest = await this.deps.load(this.id).catch(() => null)
    if (latest) this.adopt(latest)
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
/**
 * Editors of closed tabs that are still saving (or could not save). Reopening the document takes the same editor back
 * (no stale copy, no conflict with its own save); once saved they are forgotten.
 */
const closing = new Map<string, EditorController>()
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

const openDocumentIds = () =>
  new Set(
    workspaceStore
      .getState()
      .tabs.filter((t) => t.target.page === 'document')
      .map((t) => (t.target as { id: string }).id),
  )

/** Editors of tabs that were closed without the tab bar (assistant, other code): save in the background. */
function releaseClosedEditors(): void {
  const open = openDocumentIds()
  for (const [id, editor] of editors) {
    if (open.has(id)) continue
    editors.delete(id)
    closing.set(id, editor)
    notify()
    void editor.flush().then((saved) => forgetIfSaved(editor, saved))
  }
}

/**
 * A closed tab's editor is forgotten once saved; not saved, it is kept (reopening brings the changes back, the browser
 * warns before leaving).
 */
function forgetIfSaved(editor: EditorController, saved: boolean): void {
  if (!saved || closing.get(editor.id) !== editor) return // not saved, or reopened meanwhile
  closing.delete(editor.id)
  editor.dispose()
}

/** Editors of open tabs and of closed tabs that are not saved yet. */
const allEditors = () => [...editors.values(), ...closing.values()]

/** Saves again what failed (e.g. after signing in again). */
export function retryFailedSaves(): void {
  for (const editor of allEditors()) {
    if (editor.state.dirty && editor.state.error?.kind === 'failed') void editor.save().then((saved) => forgetIfSaved(editor, saved))
  }
}

/** Saves everything that is not saved yet (before signing out). Returns false if something could not be saved. */
export async function flushEditors(): Promise<boolean> {
  const saved = await Promise.all(
    allEditors().map(async (editor) => {
      const ok = await editor.flush()
      forgetIfSaved(editor, ok)
      return ok
    }),
  )
  return saved.every(Boolean)
}

/** Called once at startup: query cache for saved documents, tab „dirty“ markers, cleanup of closed tabs. */
export function configureEditors(client: QueryClient): void {
  queryClient = client
  workspaceStore.subscribe(releaseClosedEditors)
  // Session: signing in again as the same user saves what failed meanwhile (401); another user starts clean.
  let userId: string | null = null
  let signedOut = false
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.query.queryKey[0] !== qk.me[0]) return
    const me = event.query.state.data as Me | null | undefined
    if (me === null) signedOut = true
    if (!me) return
    if (userId !== null && userId !== me.id) {
      resetEditors()
      resetFormDrafts()
    } else if (signedOut && userId === me.id) retryFailedSaves()
    signedOut = false
    userId = me.id
  })
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', (event) => {
      if (allEditors().some((e) => e.pending) || hasUnsavedForms()) event.preventDefault()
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

/** The app's query client (set by `configureEditors`); the assistant's actions refresh lists with it. */
export const editorQueryClient = (): QueryClient | null => queryClient

/** Tab marker „ungespeichert“ of the tabs showing this editor. */
function syncTabMarkers(editor: EditorController): void {
  const dirty = editor.pending
  const ws = workspaceStore.getState()
  for (const tab of ws.tabs) {
    if (tab.target.page === 'document' && tab.target.id === editor.id && tab.dirty !== dirty) ws.setDirty(tab.id, dirty)
  }
}

/** An editor of a closed tab, taken back because the document is open again. */
function revive(id: string): EditorController | undefined {
  const editor = closing.get(id)
  if (!editor) return undefined
  closing.delete(id)
  editors.set(id, editor)
  queueMicrotask(() => syncTabMarkers(editor))
  notify()
  return editor
}

/** The editor of a loaded document (created on first use). */
export function editorFor(result: DocumentResult, deps: EditorDeps = defaultDeps()): EditorController {
  const existing = editors.get(result.document.id) ?? revive(result.document.id)
  if (existing) return existing
  const editor = new EditorController(result, deps)
  editors.set(editor.id, editor)
  let last = false
  editor.store.subscribe(() => {
    const dirty = editor.pending
    if (dirty === last) return
    last = dirty
    syncTabMarkers(editor)
  })
  notify()
  return editor
}

/** Editor of a document that may not have been shown yet (loads it). */
export async function ensureEditor(id: string): Promise<EditorController> {
  const existing = editors.get(id) ?? revive(id)
  if (existing) return existing
  const result = queryClient
    ? await queryClient.fetchQuery({
        queryKey: qk.documents.detail(id),
        queryFn: () => api.get<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`),
      })
    : await api.get<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`)
  return editorFor(result)
}

// ---------- Closing tabs ----------

const editorOfTab = (tabId: string): EditorController | undefined => {
  const tab = workspaceStore.getState().tabs.find((t) => t.id === tabId)
  return tab?.target.page === 'document' ? editors.get(tab.target.id) : undefined
}

/** Key of the unsaved form in a tab (master data of a customer). */
const unsavedFormOfTab = (tabId: string): string | undefined => {
  const tab = workspaceStore.getState().tabs.find((t) => t.id === tabId)
  const key = tab?.target.page === 'customer' ? customerFormKey(tab.target.id) : undefined
  return key && isFormDirty(key) ? key : undefined
}

/** Closes the tab and forgets its editor (or form input) without saving („Verwerfen“). */
export function discardAndCloseTab(tabId: string): void {
  const editor = editorOfTab(tabId)
  if (editor) {
    editor.discard()
    editors.delete(editor.id)
    editor.dispose()
    notify()
  }
  const form = unsavedFormOfTab(tabId)
  if (form) clearFormDraft(form)
  workspaceStore.getState().closeTab(tabId)
}

/**
 * Closes a tab from the tab bar. A document with unsaved changes is saved first (awaited); if that fails (offline,
 * session expired, version conflict) the tab stays open and a toast offers „Erneut versuchen“ / „Verwerfen“ – closing a
 * tab never loses changes silently. A form with a „Speichern“ button (master data) is never saved on its own: the tab
 * stays open and the toast offers „Verwerfen“. Returns true if the tab was closed.
 */
export async function closeTabSafely(tabId: string): Promise<boolean> {
  if (tabId === HOME_TAB_ID) return false
  const editor = editorOfTab(tabId)
  if (editor?.pending) {
    const saved = await editor.flush()
    const tab = workspaceStore.getState().tabs.find((t) => t.id === tabId)
    if (!tab) return false
    if (!saved || editor.pending) {
      workspaceStore.getState().focusTab(tabId)
      const error = editor.state.error
      // Same id: a second failed attempt replaces the toast (sonner dismisses asynchronously – never dismiss and
      // re-create the same id in one go).
      const reason =
        error?.kind === 'conflict'
          ? 'Der Beleg wurde inzwischen woanders geändert – bitte im Tab „Neu laden“ oder „Überschreiben“ wählen.'
          : error?.kind === 'confirm'
            ? 'Die neue Nummer braucht eine Bestätigung – bitte im Tab entscheiden.'
            : (error?.message ?? '')
      toast.error('Nicht gespeichert – der Tab bleibt offen', {
        id: `close-${tabId}`,
        description: `„${tab.title}“: ${reason}`,
        duration: Infinity,
        className: 'toast-wide',
        ...(error?.kind === 'conflict' || error?.kind === 'confirm'
          ? {}
          : { action: { label: 'Erneut versuchen', onClick: () => void closeTabSafely(tabId) } }),
        cancel: { label: 'Verwerfen', onClick: () => discardAndCloseTab(tabId) },
      })
      return false
    }
  }
  if (unsavedFormOfTab(tabId)) {
    workspaceStore.getState().focusTab(tabId)
    const title = workspaceStore.getState().tabs.find((t) => t.id === tabId)?.title ?? ''
    toast.error('Nicht gespeichert – der Tab bleibt offen', {
      id: `close-${tabId}`,
      description: `„${title}“: Die Stammdaten wurden geändert – bitte im Tab speichern.`,
      duration: Infinity,
      className: 'toast-wide',
      cancel: { label: 'Verwerfen', onClick: () => discardAndCloseTab(tabId) },
    })
    return false
  }
  toast.dismiss(`close-${tabId}`)
  return workspaceStore.getState().closeTab(tabId)
}

/** Deleted documents: their editors are thrown away (nothing left to save). */
export function forgetEditors(ids: readonly string[]): void {
  for (const id of ids) {
    const editor = editors.get(id) ?? closing.get(id)
    if (!editor) continue
    editor.discard()
    editor.dispose()
    editors.delete(id)
    closing.delete(id)
    notify()
  }
}

/** For tests. */
export function resetEditors(): void {
  for (const editor of allEditors()) editor.dispose()
  editors.clear()
  closing.clear()
}
