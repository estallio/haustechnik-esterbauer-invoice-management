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

export const SETTINGS_SECTIONS = ['company', 'numbers', 'mail', 'import', 'suppliers'] as const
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
export const SetListViewInputSchema = z.object({
  list: z.enum(['documents', 'customers', 'catalog']),
  filter: DocumentsFilterSchema.optional().describe('Nur documents: Filter der Belegliste'),
  q: z.string().max(200).optional().describe('Suchtext (Kunden, Katalog)'),
  supplierId: z.string().min(1).optional().describe('Nur catalog: Lieferant'),
})
export const CloseTabsInputSchema = z
  .object({
    tabIds: z.array(z.string().min(1)).max(30).optional().describe('tabId aus activeView.tabs'),
    all: z.boolean().optional().describe('true: alle Tabs außer dem Start-Tab'),
  })
  .refine((v) => v.all === true || (v.tabIds?.length ?? 0) > 0, { message: 'tabIds oder all angeben' })
export const OpenPreviewInputSchema = z.object({ documentId: z.string().min(1) })
export const SetEditorViewInputSchema = z.object({
  documentId: z.string().min(1),
  showPurchase: z.boolean().optional().describe('Einkaufspreise/Aufschlag einblenden'),
  collapseGroups: z.boolean().optional().describe('Alle Gruppen zuklappen (true) oder aufklappen (false)'),
})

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
  set_list_view: {
    description: 'Setzt Filter/Suche einer Liste im Start-Tab (Belegliste, Kundenliste, Artikelkatalog), sichtbar wie eine Eingabe des Benutzers.',
    inputSchema: SetListViewInputSchema,
  },
  close_tabs: {
    description: 'Schließt Tabs wie ein Klick auf das × (ungespeicherte Änderungen werden vorher gespeichert; der Start-Tab bleibt). `all: true` schließt alle anderen Tabs.',
    inputSchema: CloseTabsInputSchema,
  },
  open_preview: {
    description: 'Speichert offene Änderungen und zeigt im Chat einen Link zur PDF-Vorschau des Belegs (stellt nicht aus).',
    inputSchema: OpenPreviewInputSchema,
  },
  set_editor_view: {
    description: 'Ansicht im Beleg-Editor: Einkaufspreise einblenden, Gruppen auf-/zuklappen. Ändert keine Daten.',
    inputSchema: SetEditorViewInputSchema,
  },
} as const
export type UiToolName = keyof typeof UI_TOOLS
export const UI_TOOL_NAMES = Object.keys(UI_TOOLS) as UiToolName[]

/** One line of the open document as the assistant sees it (outline, not the full document). */
export const EditorLineSchema = z.object({
  id: z.string(),
  /** Position number as in the editor: „2.3“, group „2“, alternative „2.3A“. */
  pos: z.string(),
  kind: z.enum(['group', 'position', 'alternative']),
  title: z.string(),
  quantity: z.number().optional(),
  unit: z.string().optional(),
  /** Unit price, formatted („245,00 €“). */
  price: z.string().optional(),
  discountPercent: z.number().optional(),
  /** Line total (after line discount), formatted. */
  total: z.string().optional(),
})

/** Summary of the document open in the active tab's editor (incl. unsaved changes). */
export const EditorContextSchema = z.object({
  documentId: z.string(),
  type: z.enum(['OFFER', 'INVOICE']),
  number: z.string().nullable(),
  status: z.string(),
  issued: z.boolean(),
  customerId: z.string().nullable(),
  customerName: z.string(),
  siteName: z.string().nullable(),
  subject: z.string(),
  /** Einleitung / Schlusstext as the editor shows them (line breaks kept). */
  headerText: z.string().max(4000).optional(),
  footerText: z.string().max(4000).optional(),
  date: z.string().optional(),
  validUntil: z.string().nullable().optional(),
  vatRate: z.number(),
  discountPercent: z.number(),
  netTotal: z.string(),
  grossTotal: z.string(),
  /** Selected line (pos number or id). */
  selected: z.string().nullable(),
  items: z.array(EditorLineSchema).max(300),
  /** More lines than listed. */
  truncated: z.boolean().optional(),
})
export type EditorContext = z.infer<typeof EditorContextSchema>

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
  /** The document open in the active tab (editor state incl. unsaved changes). */
  editor: EditorContextSchema.optional(),
  /** What the user did with the assistant's actions since the last request (e.g. „… rückgängig gemacht“). */
  notes: z.array(z.string().max(300)).max(20).optional(),
})
export type ActiveView = z.infer<typeof ActiveViewSchema>
