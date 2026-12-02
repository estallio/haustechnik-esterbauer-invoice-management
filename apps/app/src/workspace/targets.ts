// Typed navigation targets (docs/AGENT-KONZEPT.md § 4). Every tab, every sidebar link and later every assistant
// UI tool (`navigate`, `open_tabs`, `set_list_view`) uses an `AppTarget` – never a free URL. The URL is derived from
// the target (and parsed back for deep links / the back button).
import { z } from 'zod'

export const DOCUMENT_VIEWS = ['todo', 'drafts', 'open-invoices', 'offers-sent'] as const
export type DocumentView = (typeof DOCUMENT_VIEWS)[number]

export const DOCUMENT_VIEW_LABELS: Record<DocumentView, string> = {
  todo: 'Zu erledigen',
  drafts: 'Entwürfe',
  'open-invoices': 'Offene Rechnungen',
  'offers-sent': 'Angebote beim Kunden',
}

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

/** List/overview pages live in the fixed home tab; detail pages (a document, a customer) get their own tabs. */
export const LIST_PAGES = ['documents', 'customers', 'catalog', 'settings'] as const satisfies readonly AppPage[]
export type ListTarget = Extract<AppTarget, { page: (typeof LIST_PAGES)[number] }>
export type DetailTarget = Exclude<AppTarget, ListTarget>

export const isListTarget = (target: AppTarget): target is ListTarget => (LIST_PAGES as readonly string[]).includes(target.page)

/** Identity of a tab: the same document/customer is never open twice. */
export function targetKey(target: AppTarget): string {
  switch (target.page) {
    case 'document':
    case 'customer':
      return `${target.page}:${target.id}`
    default:
      return target.page
  }
}

/** Fallback title until the content is loaded (the views set the real title, e.g. „Angebot 2026-018 · Berger“). */
export function defaultTitle(target: AppTarget): string {
  switch (target.page) {
    case 'documents':
      return 'Angebote & Rechnungen'
    case 'document':
      return 'Beleg'
    case 'customers':
      return 'Kunden'
    case 'customer':
      return 'Kunde'
    case 'catalog':
      return 'Artikel & Kataloge'
    case 'settings':
      return 'Einstellungen'
  }
}

/** Area of the left navigation a target belongs to. */
export function navAreaOf(target: AppTarget): 'documents' | 'customers' | 'catalog' | 'settings' {
  switch (target.page) {
    case 'document':
      return 'documents'
    case 'customer':
      return 'customers'
    default:
      return target.page
  }
}

// ---------- URL mapping ----------

/** Location of a target for TanStack Router (`router.navigate(targetToLocation(t))`). */
export type TargetLocation =
  | { to: '/belege'; search: DocumentsSearch }
  | { to: '/belege/$id'; params: { id: string }; search: { position?: string } }
  | { to: '/kunden'; search: { q?: string; id?: string } }
  | { to: '/kunden/$id'; params: { id: string }; search: { tab?: CustomerTab } }
  | { to: '/artikel'; search: { q?: string; supplier?: string } }
  | { to: '/einstellungen'; search: { section?: SettingsSection } }

const compact = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0))) as T

export const DocumentsSearchSchema = z.object({
  type: z.enum(['OFFER', 'INVOICE']).optional().catch(undefined),
  view: z.enum(DOCUMENT_VIEWS).optional().catch(undefined),
  status: DocumentStatusFilterSchema.optional().catch(undefined),
  customer: z.string().min(1).optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  ids: z
    .union([
      z.array(z.string().min(1)),
      z
        .string()
        .min(1)
        .transform((id) => [id]),
    ])
    .optional()
    .catch(undefined),
  year: z.coerce.number().int().min(1900).max(9999).optional().catch(undefined),
})
export type DocumentsSearch = z.input<typeof DocumentsSearchSchema>

export const CustomersSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  id: z.string().min(1).optional().catch(undefined),
})
export const CustomerSearchSchema = z.object({ tab: z.enum(CUSTOMER_TABS).optional().catch(undefined) })
export const DocumentSearchSchema = z.object({ position: z.string().min(1).optional().catch(undefined) })
export const CatalogSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  supplier: z.string().min(1).optional().catch(undefined),
})
export const SettingsSearchSchema = z.object({ section: z.enum(SETTINGS_SECTIONS).optional().catch(undefined) })

export function targetToLocation(target: AppTarget): TargetLocation {
  switch (target.page) {
    case 'documents': {
      const f = target.filter ?? {}
      return {
        to: '/belege',
        search: compact({ type: f.type, view: f.view, status: f.status, customer: f.customerId, q: f.q, ids: f.ids, year: f.year }),
      }
    }
    case 'document':
      return { to: '/belege/$id', params: { id: target.id }, search: compact({ position: target.positionId }) }
    case 'customers':
      return { to: '/kunden', search: compact({ q: target.q, id: target.id }) }
    case 'customer':
      return { to: '/kunden/$id', params: { id: target.id }, search: compact({ tab: target.tab }) }
    case 'catalog':
      return { to: '/artikel', search: compact({ q: target.q, supplier: target.supplierId }) }
    case 'settings':
      return { to: '/einstellungen', search: compact({ section: target.section }) }
  }
}

/** Target of a router location (route full path + params + validated search), `null` for routes outside the workspace. */
export function locationToTarget(fullPath: string, params: Record<string, string>, search: Record<string, unknown>): AppTarget | null {
  switch (fullPath) {
    case '/belege': {
      const s = DocumentsSearchSchema.parse(search)
      const filter = compact({ type: s.type, view: s.view, status: s.status, customerId: s.customer, q: s.q, ids: s.ids, year: s.year })
      return Object.keys(filter).length > 0 ? { page: 'documents', filter } : { page: 'documents' }
    }
    case '/belege/$id': {
      if (!params.id) return null
      const s = DocumentSearchSchema.parse(search)
      return compact({ page: 'document' as const, id: params.id, positionId: s.position })
    }
    case '/kunden': {
      const s = CustomersSearchSchema.parse(search)
      return compact({ page: 'customers' as const, q: s.q, id: s.id })
    }
    case '/kunden/$id': {
      if (!params.id) return null
      const s = CustomerSearchSchema.parse(search)
      return compact({ page: 'customer' as const, id: params.id, tab: s.tab })
    }
    case '/artikel': {
      const s = CatalogSearchSchema.parse(search)
      return compact({ page: 'catalog' as const, q: s.q, supplierId: s.supplier })
    }
    case '/einstellungen': {
      const s = SettingsSearchSchema.parse(search)
      return compact({ page: 'settings' as const, section: s.section })
    }
    default:
      return null
  }
}

/** Stable comparison of two targets (same page, same parameters). */
export function sameTarget(a: AppTarget, b: AppTarget): boolean {
  return stableStringify(a) === stableStringify(b)
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}
