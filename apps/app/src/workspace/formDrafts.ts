// Unsaved input of forms with a „Speichern“ button (master data of a customer, settings). It lives outside React, so
// switching tabs never loses typed text; the tab showing such a form gets the „ungespeichert“ marker, closing it, leaving
// the page and signing out warn. Only the changed fields are kept: everything else follows the saved data, also when that
// changes elsewhere meanwhile.
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { workspaceStore } from './store'
import type { WorkspaceTab } from './store'

/** Changed fields of a form; `{}` = the form is open, nothing changed. */
type FormDraft = Readonly<Record<string, unknown>>

const store = createStore<{ drafts: Readonly<Record<string, FormDraft>> }>()(() => ({ drafts: {} }))

export const COMPANY_FORM_KEY = 'settings:company'
export const NUMBERS_FORM_KEY = 'settings:numbers'
const CUSTOMER_PREFIX = 'customer:'
export const customerFormKey = (id: string) => `${CUSTOMER_PREFIX}${id}`

const hasChanges = (draft: FormDraft | undefined) => draft !== undefined && Object.keys(draft).length > 0
const dirtyKeys = () => Object.entries(store.getState().drafts).flatMap(([key, draft]) => (hasChanges(draft) ? [key] : []))

const setDraft = (key: string, draft: FormDraft) => store.setState((s) => ({ drafts: { ...s.drafts, [key]: draft } }))

/** Opens a form for editing (keeps what is already typed), optionally with changed fields. */
export function openFormDraft(key: string, changes: FormDraft = {}): void {
  if (!store.getState().drafts[key]) setDraft(key, changes)
}

/** Throws the input away – with `sent` only if nothing was typed since that draft was sent. */
export function clearFormDraft(key: string, sent?: FormDraft): void {
  const { drafts } = store.getState()
  if (!(key in drafts) || (sent && drafts[key] !== sent)) return
  const { [key]: _gone, ...rest } = drafts
  store.setState({ drafts: rest })
}

export const isFormDirty = (key: string): boolean => hasChanges(store.getState().drafts[key])
export const hasUnsavedForms = (): boolean => dirtyKeys().length > 0

/** All input is thrown away (another user signs in; tests). */
export const resetFormDrafts = (): void => store.setState({ drafts: {} })

/** Whether the form has unsaved input. */
export const useFormDirty = (key: string): boolean => useStore(store, (s) => hasChanges(s.drafts[key]))

/** A form's values: the saved ones with the typed changes on top (`null` while the saved ones are not loaded). */
export function useFormDraft<T extends object>(key: string, saved: T | null) {
  const draft = useStore(store, (s) => s.drafts[key])
  const field = (name: string) => (saved as Record<string, unknown> | null)?.[name]
  return {
    open: draft !== undefined,
    values: saved && ({ ...saved, ...draft } as T),
    dirty: saved !== null && draft !== undefined && Object.keys(draft).some((name) => draft[name] !== field(name)),
    setValues: (next: T) => setDraft(key, Object.fromEntries(Object.entries(next).filter(([name, value]) => value !== field(name)))),
    discard: () => clearFormDraft(key),
    /** Call before sending; the returned function forgets the input unless something was typed meanwhile. */
    sending: () => () => clearFormDraft(key, draft),
  }
}

// ---------- Tab markers ----------

function hasDirtyForm(tab: WorkspaceTab): boolean {
  switch (tab.target.page) {
    case 'customer':
      return isFormDirty(customerFormKey(tab.target.id))
    case 'customers':
      return dirtyKeys().some((key) => key.startsWith(CUSTOMER_PREFIX))
    case 'settings':
      return isFormDirty(COMPANY_FORM_KEY) || isFormDirty(NUMBERS_FORM_KEY)
    default:
      return false
  }
}

function syncTabMarkers(): void {
  const { tabs, setDirty } = workspaceStore.getState()
  // Document tabs are marked by their editor.
  for (const tab of tabs) if (tab.target.page !== 'document' && tab.dirty !== hasDirtyForm(tab)) setDirty(tab.id, !tab.dirty)
}

store.subscribe(syncTabMarkers)
workspaceStore.subscribe((state, previous) => {
  if (state.tabs === previous.tabs) return
  // A closed customer tab takes its form along (`closeTabSafely` asks before) – unless the customer list still shows it.
  for (const { target } of previous.tabs) {
    if (target.page !== 'customer') continue
    const shown = state.tabs.some((t) => (t.target.page === 'customer' || t.target.page === 'customers') && t.target.id === target.id)
    if (!shown) clearFormDraft(customerFormKey(target.id))
  }
  syncTabMarkers()
})
