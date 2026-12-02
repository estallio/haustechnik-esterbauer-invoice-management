// Typed navigation targets and the UI tools of the assistant (docs/AGENT-KONZEPT.md § 4). The app (tabs, sidebar, URL)
// and the agent server (tool schemas) share these schemas, so the model can only ever name targets the app knows – never
// a free URL.
import { z } from 'zod'

export const DOCUMENT_VIEWS = ['todo', 'drafts', 'open-invoices', 'offers-sent'] as const
export type DocumentView = (typeof DOCUMENT_VIEWS)[number]

export const DocumentStatusFilterSchema = z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'INVOICED', 'PAID', 'CANCELLED'])

export const DocumentsFilterSchema = z.object({
  type: z.enum(['OFFER', 'INVOICE']).optional(),
  /** Saved view (Zu erledigen, Entwürfe, …). */
  view: z.enum(DOCUMENT_VIEWS).optional(),
  status: DocumentStatusFilterSchema.optional(),
  customerId: z.string().min(1).optional(),
  q: z.string().optional(),
  /** Only these documents (e.g. a list the assistant found). */
  ids: z.array(z.string().min(1)).max(200).optional(),
  year: z.int().min(1900).max(9999).optional(),
})
export type DocumentsFilter = z.infer<typeof DocumentsFilterSchema>

export const CUSTOMER_TABS = ['overview', 'sites', 'documents', 'files'] as const
export type CustomerTab = (typeof CUSTOMER_TABS)[number]

export const SETTINGS_SECTIONS = ['company', 'numbers', 'app'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export const AppTargetSchema = z.discriminatedUnion('page', [
  z.object({ page: z.literal('documents'), filter: DocumentsFilterSchema.optional() }),
  z.object({ page: z.literal('document'), id: z.string().min(1), positionId: z.string().min(1).optional() }),
  z.object({ page: z.literal('customers'), q: z.string().optional(), id: z.string().min(1).optional() }),
  z.object({ page: z.literal('customer'), id: z.string().min(1), tab: z.enum(CUSTOMER_TABS).optional() }),
  z.object({ page: z.literal('catalog'), q: z.string().optional(), supplierId: z.string().min(1).optional() }),
  z.object({ page: z.literal('settings'), section: z.enum(SETTINGS_SECTIONS).optional() }),
])
export type AppTarget = z.infer<typeof AppTargetSchema>
export type AppPage = AppTarget['page']

// ---------- UI tools (executed in the browser) ----------

/** At most this many tabs per `open_tabs` call (the app enforces the same limit). */
export const MAX_UI_TABS_PER_CALL = 6

export const NavigateInputSchema = z.object({ target: AppTargetSchema })
export const OpenTabsInputSchema = z.object({
  targets: z.array(AppTargetSchema).min(1).max(MAX_UI_TABS_PER_CALL),
  layout: z.enum(['split']).optional(),
})
export const FocusTabInputSchema = z.object({ tabId: z.string().min(1) })
export const HighlightInputSchema = z.object({ target: AppTargetSchema })

/** Tool name → description (German, for the model) and input schema. No `execute`: the browser runs these. */
export const UI_TOOLS = {
  navigate: {
    description:
      'Zeigt eine Seite der App im aktiven Tab (Belegliste mit Filter, Beleg, Kunden, Kunde, Artikelkatalog, Einstellungen). Bei ungespeicherten Änderungen öffnet die App einen neuen Tab. Nur Ziele aus dem Schema, nie freie URLs. IDs nur aus Tool-Ergebnissen verwenden.',
    inputSchema: NavigateInputSchema,
  },
  open_tabs: {
    description:
      'Öffnet mehrere Seiten als Tabs (höchstens 6), mit layout "split" nebeneinander (zum Vergleichen, nimmt die ersten beiden). IDs nur aus Tool-Ergebnissen verwenden.',
    inputSchema: OpenTabsInputSchema,
  },
  focus_tab: {
    description: 'Wechselt zu einem bereits offenen Tab (tabId aus activeView.tabs).',
    inputSchema: FocusTabInputSchema,
  },
  highlight: {
    description: 'Hebt einen Beleg oder eine Position hervor: öffnet/fokussiert den Beleg-Tab und springt zur Position (positionId).',
    inputSchema: HighlightInputSchema,
  },
} as const
export type UiToolName = keyof typeof UI_TOOLS
export const UI_TOOL_NAMES = Object.keys(UI_TOOLS) as UiToolName[]

/** The view context sent with every chat request (not stored in the thread). */
export const ActiveViewSchema = z.object({
  activeTabId: z.string(),
  layout: z.enum(['single', 'split']),
  splitTabIds: z.array(z.string()).default([]),
  tabs: z
    .array(
      z.object({
        id: z.string(),
        target: AppTargetSchema,
        title: z.string(),
        dirty: z.boolean(),
        openedBy: z.enum(['user', 'assistant']),
        /** Tab group (pane) the tab belongs to in split view. */
        groupId: z.string().optional(),
      }),
    )
    .max(40),
  /** Tab groups (max. two panes) and the focused one. */
  groups: z.array(z.object({ id: z.string(), tabIds: z.array(z.string()) })).max(2).optional(),
  activeGroupId: z.string().optional(),
  /** Selected documents in the list / current row. */
  selection: z.object({ kind: z.string(), ids: z.array(z.string()).max(50) }).optional(),
})
export type ActiveView = z.infer<typeof ActiveViewSchema>
