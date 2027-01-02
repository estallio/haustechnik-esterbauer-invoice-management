// Query keys and query/mutation hooks per resource (TanStack Query). All server state lives here; components never
// call `fetch` themselves.
import { keepPreviousData, queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { ApiError, api } from './client'
import type {
  Article,
  ArticleSearchResult,
  Company,
  Customer,
  CustomerInput,
  CustomerOverview,
  CustomerUpdateInput,
  DocumentChecksResult,
  DocumentDeleteResult,
  DocumentListResult,
  DocumentResult,
  DocumentSummary,
  DocumentType,
  DocumentUpdateInput,
  FileInfo,
  Me,
  NumberRanges,
  NumberRangesUpdate,
  Paged,
  PriceComparison,
  Site,
  SiteInput,
  StoredDocument,
  Supplier,
  LoginTestResult,
  DocumentMail,
  DocumentMailInput,
  MailAccount,
  MailAccountInput,
  MailAccountTest,
  MailboxMessage,
  MailboxSettings,
  MailboxSettingsInput,
  SupplierAccount,
  SupplierAccountInput,
  SupplierFetchRun,
  SupplierSourceInfo,
  CatalogImport,
  DiscountGroup,
  LegacyImportReport,
} from './types'

// ---------- Keys ----------

export interface DocumentListParams {
  type?: DocumentType
  status?: string
  customerId?: string
  q?: string
  dateFrom?: string
  dateTo?: string
}

export const qk = {
  me: ['me'] as const,
  documents: {
    all: ['documents'] as const,
    list: (params: DocumentListParams) => ['documents', 'list', params] as const,
    detail: (id: string) => ['documents', 'detail', id] as const,
    checks: (id: string) => ['documents', 'checks', id] as const,
  },
  customers: {
    all: ['customers'] as const,
    list: (q: string) => ['customers', 'list', q] as const,
    detail: (id: string) => ['customers', 'detail', id] as const,
    overview: (id: string) => ['customers', 'overview', id] as const,
    sites: (id: string) => ['customers', 'sites', id] as const,
  },
  files: {
    all: ['files'] as const,
    of: (owner: FileOwner) => ['files', owner.kind, owner.id] as const,
  },
  settings: {
    company: ['settings', 'company'] as const,
    numberRanges: ['settings', 'number-ranges'] as const,
  },
  catalog: {
    suppliers: ['catalog', 'suppliers'] as const,
    search: (q: string, supplierId: string | undefined) => ['catalog', 'search', q, supplierId ?? null] as const,
    article: (supplierId: string, articleNo: string) => ['catalog', 'article', supplierId, articleNo] as const,
    compare: (supplierId: string, articleNo: string) => ['catalog', 'compare', supplierId, articleNo] as const,
    imports: ['catalog', 'imports'] as const,
  },
}

export type FileOwner = { kind: 'customer' | 'document'; id: string }
const ownerPath = (owner: FileOwner) =>
  `/api/${owner.kind === 'customer' ? 'customers' : 'documents'}/${encodeURIComponent(owner.id)}/files`

// ---------- Session ----------

/** Current user, `null` when not signed in. */
export const meQuery = queryOptions({
  queryKey: qk.me,
  queryFn: async () => {
    // Better Auth answers 200 with `null` without a session (no 401 noise in the console), then the role from /api/me.
    const session = await api.get<{ user: { id: string } } | null>('/api/auth/get-session')
    if (!session) return null
    try {
      return await api.get<Me>('/api/me')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null
      throw error
    }
  },
  staleTime: 5 * 60_000,
  meta: { silent: true },
})

export const useMe = () => useQuery(meQuery)

/** Sends a 6-digit sign-in code by e-mail (the same answer whether or not the address has an account). */
export function useRequestLoginCode() {
  return useMutation({
    mutationFn: (email: string) => api.post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }),
    meta: { silent: true },
  })
}

export function useSignIn() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { email: string; otp: string }) => api.post('/api/auth/sign-in/email-otp', input),
    onSuccess: async () => {
      // Fresh start for the new session (the router's guard loads `me` again).
      client.removeQueries()
      await client.fetchQuery(meQuery)
    },
    meta: { silent: true },
  })
}

/** Ends the session and forgets the loaded data – only once the server confirmed it (else the session is still valid). */
export async function signOut(client: QueryClient): Promise<void> {
  try {
    await api.post('/api/auth/sign-out', {})
  } catch (error) {
    // Session already gone: signed out as well.
    if (!(error instanceof ApiError && error.status === 401)) throw error
  }
  client.clear()
  client.setQueryData(qk.me, null)
}

// ---------- Documents ----------

const PAGE = 200

export function useDocumentList(params: DocumentListParams, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: qk.documents.list(params),
    queryFn: ({ pageParam, signal }) =>
      api.get<DocumentListResult>('/api/documents', { ...params, limit: PAGE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined),
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  })
}

/** One page (up to 200) of documents – for counts and small lists. */
export const documentPageQuery = (params: DocumentListParams & { limit?: number }) =>
  queryOptions({
    queryKey: [...qk.documents.list(params), 'page', params.limit ?? PAGE],
    queryFn: ({ signal }) => api.get<DocumentListResult>('/api/documents', { ...params, limit: params.limit ?? PAGE }, signal),
  })

export const documentQuery = (id: string) =>
  queryOptions({
    queryKey: qk.documents.detail(id),
    queryFn: ({ signal }) => api.get<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`, undefined, signal),
  })

export const useDocument = (id: string | null | undefined) => useQuery({ ...documentQuery(id ?? ''), enabled: Boolean(id) })

export const useDocumentChecks = (id: string | null | undefined) =>
  useQuery({
    queryKey: qk.documents.checks(id ?? ''),
    queryFn: ({ signal }) => api.get<DocumentChecksResult>(`/api/documents/${encodeURIComponent(id ?? '')}/checks`, undefined, signal),
    enabled: Boolean(id),
  })

function useDocumentsInvalidation() {
  const client = useQueryClient()
  /** `deletedId`: not refetched (it is gone; its tab is being closed). */
  return (deletedId?: string) =>
    Promise.all([
      client.invalidateQueries({
        queryKey: qk.documents.all,
        predicate: (q) => !deletedId || !(q.queryKey[1] !== 'list' && q.queryKey[2] === deletedId),
      }),
      client.invalidateQueries({ queryKey: qk.customers.all }),
      client.invalidateQueries({ queryKey: qk.files.all }),
    ])
}

export function useCreateDocument() {
  const invalidate = useDocumentsInvalidation()
  return useMutation({
    mutationFn: (input: { type: DocumentType; customerId?: string; siteId?: string }) => api.post<DocumentResult>('/api/documents', input),
    onSuccess: () => invalidate(),
  })
}

export function useUpdateDocument() {
  const invalidate = useDocumentsInvalidation()
  return useMutation({
    mutationFn: ({ id, ...input }: DocumentUpdateInput & { id: string }) =>
      api.patch<DocumentResult>(`/api/documents/${encodeURIComponent(id)}`, input),
    onSuccess: () => invalidate(),
  })
}

export function useDuplicateDocument() {
  const invalidate = useDocumentsInvalidation()
  return useMutation({
    mutationFn: (id: string) => api.post<DocumentResult>(`/api/documents/${encodeURIComponent(id)}/duplicate`, {}),
    onSuccess: () => invalidate(),
  })
}

export function useConvertOffer() {
  const invalidate = useDocumentsInvalidation()
  return useMutation({
    /** `selection`: position id → chosen alternative id (missing = keep the position). */
    mutationFn: ({ id, selection = {} }: { id: string; selection?: Record<string, string> }) =>
      api.post<{ invoice: StoredDocument; offer: StoredDocument }>(`/api/documents/${encodeURIComponent(id)}/convert`, { selection }),
    onSuccess: () => invalidate(),
  })
}

export type IssueResult = DocumentResult & { file: FileInfo }

export function useIssueDocument() {
  const invalidate = useDocumentsInvalidation()
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, version }: { id: string; version?: number }) =>
      api.post<IssueResult>(`/api/documents/${encodeURIComponent(id)}/issue`, version ? { version } : {}),
    onSuccess: (result) => {
      client.setQueryData(qk.documents.detail(result.document.id), { document: result.document, checks: result.checks })
      return invalidate()
    },
    // Failed: the document may still have a newer version (see `IssueDialog`).
    onError: () => void invalidate(),
    // 422 `issue_blocked` / 409 are shown in the dialog.
    meta: { silent: true },
  })
}

export function useDeleteDocument() {
  const invalidate = useDocumentsInvalidation()
  return useMutation({
    mutationFn: ({ id, confirm }: { id: string; confirm?: boolean }) =>
      api.delete<DocumentDeleteResult>(`/api/documents/${encodeURIComponent(id)}`, confirm ? { confirm: 'true' } : undefined),
    onSuccess: (_result, { id }) => invalidate(id),
    // 409 `confirmation_required` is handled by the dialog.
    meta: { silent: true },
  })
}

// ---------- Customers ----------

export const useCustomers = (q: string) =>
  useQuery({
    queryKey: qk.customers.list(q),
    queryFn: ({ signal }) => api.get<Paged<Customer>>('/api/customers', { q, limit: 200 }, signal),
    placeholderData: keepPreviousData,
  })

/** The customer list with all pages („Weitere laden“). */
export const useCustomerList = (q: string) =>
  useInfiniteQuery({
    queryKey: [...qk.customers.list(q), 'pages'],
    queryFn: ({ pageParam, signal }) => api.get<Paged<Customer>>('/api/customers', { q, limit: PAGE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined),
    placeholderData: keepPreviousData,
  })

export const customerQuery = (id: string) =>
  queryOptions({
    queryKey: qk.customers.detail(id),
    queryFn: ({ signal }) => api.get<Customer>(`/api/customers/${encodeURIComponent(id)}`, undefined, signal),
  })

export const useCustomer = (id: string | null | undefined) => useQuery({ ...customerQuery(id ?? ''), enabled: Boolean(id) })

export const useCustomerOverview = (id: string | null | undefined) =>
  useQuery({
    queryKey: qk.customers.overview(id ?? ''),
    queryFn: ({ signal }) => api.get<CustomerOverview>(`/api/customers/${encodeURIComponent(id ?? '')}/overview`, undefined, signal),
    enabled: Boolean(id),
  })

export const useSites = (customerId: string) =>
  useQuery({
    queryKey: qk.customers.sites(customerId),
    queryFn: ({ signal }) => api.get<{ items: Site[] }>(`/api/customers/${encodeURIComponent(customerId)}/sites`, undefined, signal),
    enabled: Boolean(customerId),
  })

export function useCreateCustomer() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: CustomerInput) => api.post<Customer>('/api/customers', input),
    onSuccess: () => client.invalidateQueries({ queryKey: qk.customers.all }),
  })
}

export function useUpdateCustomer(id: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: CustomerUpdateInput) => api.patch<Customer>(`/api/customers/${encodeURIComponent(id)}`, input),
    onSuccess: () => client.invalidateQueries({ queryKey: qk.customers.all }),
  })
}

export function useDeleteCustomer() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.delete<Customer>(`/api/customers/${encodeURIComponent(id)}`),
    onSuccess: (_result, id) =>
      Promise.all([
        // The deleted customer is not refetched (it is gone; its tab is being closed).
        client.invalidateQueries({ queryKey: qk.customers.all, predicate: (q) => !(q.queryKey[1] !== 'list' && q.queryKey[2] === id) }),
        client.invalidateQueries({ queryKey: qk.documents.all }),
      ]),
  })
}

export function useSiteMutations(customerId: string) {
  const client = useQueryClient()
  const base = `/api/customers/${encodeURIComponent(customerId)}/sites`
  const onSuccess = () => client.invalidateQueries({ queryKey: qk.customers.all })
  return {
    create: useMutation({ mutationFn: (input: SiteInput) => api.post<Site>(base, input), onSuccess }),
    update: useMutation({
      mutationFn: ({ siteId, ...input }: SiteInput & { siteId: string }) => api.patch<Site>(`${base}/${encodeURIComponent(siteId)}`, input),
      onSuccess,
    }),
    remove: useMutation({ mutationFn: (siteId: string) => api.delete<Site>(`${base}/${encodeURIComponent(siteId)}`), onSuccess }),
  }
}

// ---------- Files ----------

export const useFiles = (owner: FileOwner | null) =>
  useQuery({
    queryKey: owner ? qk.files.of(owner) : ['files', 'none'],
    queryFn: ({ signal }) => api.get<{ items: FileInfo[] }>(ownerPath(owner!), undefined, signal),
    enabled: owner !== null,
  })

export function useFileMutations(owner: FileOwner) {
  const client = useQueryClient()
  const onSuccess = () =>
    Promise.all([client.invalidateQueries({ queryKey: qk.files.all }), client.invalidateQueries({ queryKey: qk.customers.all })])
  return {
    upload: useMutation({
      mutationFn: (file: File) => {
        const form = new FormData()
        form.append('file', file, file.name)
        return api.post<FileInfo>(ownerPath(owner), form)
      },
      onSuccess,
    }),
    remove: useMutation({ mutationFn: (fileId: string) => api.delete<FileInfo>(`/api/files/${encodeURIComponent(fileId)}`), onSuccess }),
  }
}

// ---------- Settings ----------

export const useCompanySettings = () =>
  useQuery({
    queryKey: qk.settings.company,
    queryFn: async ({ signal }) => {
      try {
        return await api.get<Company>('/api/settings/company', undefined, signal)
      } catch (error) {
        if (error instanceof ApiError && error.code === 'company_not_configured') return null
        throw error
      }
    },
  })

export const useNumberRanges = () =>
  useQuery({
    queryKey: qk.settings.numberRanges,
    queryFn: ({ signal }) => api.get<NumberRanges>('/api/settings/number-ranges', undefined, signal),
  })

export function useSettingsMutations() {
  const client = useQueryClient()
  return {
    company: useMutation({
      mutationFn: (input: Company) => api.put<Company>('/api/settings/company', input),
      onSuccess: (data) => client.setQueryData(qk.settings.company, data),
    }),
    numberRanges: useMutation({
      mutationFn: (input: NumberRangesUpdate) => api.put<NumberRanges>('/api/settings/number-ranges', input),
      onSuccess: (data) => client.setQueryData(qk.settings.numberRanges, data),
    }),
  }
}

// ---------- Catalog ----------

export const useSuppliers = () =>
  useQuery({
    queryKey: qk.catalog.suppliers,
    queryFn: ({ signal }) => api.get<{ items: Supplier[] }>('/api/suppliers', undefined, signal),
    // While a fetch or import runs, follow it.
    refetchInterval: (query) =>
      query.state.data?.items.some((s) => s.lastFetch?.status === 'running' || s.lastImport?.status === 'running') ? 2000 : false,
  })

// ---------- E-mail ----------

const mailAccountKey = ['mail', 'account'] as const
const documentMailsKey = (id: string) => ['mail', 'document', id] as const

/** The app's mail account without its password (admins only). */
export const useMailAccount = (enabled: boolean) =>
  useQuery({
    queryKey: mailAccountKey,
    queryFn: ({ signal }) => api.get<MailAccount | null>('/api/mail-account', undefined, signal),
    enabled,
  })

export function useMailAccountMutations() {
  const client = useQueryClient()
  const refresh = () => {
    void client.invalidateQueries({ queryKey: mailAccountKey })
    // The Datanorm section shows which account is read.
    void client.invalidateQueries({ queryKey: ['catalog', 'mailbox'] })
  }
  // The section shows errors itself.
  const meta = { silent: true }
  return {
    save: useMutation({ mutationFn: (input: MailAccountInput) => api.put<MailAccount>('/api/mail-account', input), onSuccess: refresh, meta }),
    remove: useMutation({ mutationFn: () => api.delete<{ deleted: boolean }>('/api/mail-account'), onSuccess: refresh, meta }),
    /** Signs in to both servers; saves and sends nothing. */
    test: useMutation({ mutationFn: (input: MailAccountInput) => api.post<MailAccountTest>('/api/mail-account/test', input), meta }),
    testMail: useMutation({ mutationFn: () => api.post<{ sentTo: string }>('/api/mail-account/test-mail'), meta }),
  }
}

/** Mails with this document to customers, newest first. */
export const useDocumentMails = (id: string) =>
  useQuery({
    queryKey: documentMailsKey(id),
    queryFn: ({ signal }) => api.get<{ items: DocumentMail[] }>(`/api/documents/${encodeURIComponent(id)}/mails`, undefined, signal),
  })

export function useDocumentMailMutations(id: string) {
  const client = useQueryClient()
  return {
    send: useMutation({
      mutationFn: (input: DocumentMailInput) => api.post<DocumentMail>(`/api/documents/${encodeURIComponent(id)}/mails`, input),
      // A failed attempt is logged, too.
      onSettled: () => void client.invalidateQueries({ queryKey: documentMailsKey(id) }),
      meta: { silent: true },
    }),
  }
}

/** Reading the Datanorm mails: settings and last check (admins only). */
export const useMailbox = (enabled: boolean) =>
  useQuery({
    queryKey: ['catalog', 'mailbox'] as const,
    queryFn: ({ signal }) => api.get<MailboxSettings>('/api/datanorm-mailbox', undefined, signal),
    enabled,
  })

export const useMailboxMessages = (enabled: boolean) =>
  useQuery({
    queryKey: ['catalog', 'mailbox', 'messages'] as const,
    queryFn: ({ signal }) => api.get<{ items: MailboxMessage[] }>('/api/datanorm-mailbox/messages', undefined, signal),
    enabled,
  })

export function useMailboxMutations() {
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey: ['catalog'] })
  return {
    save: useMutation({ mutationFn: (input: MailboxSettingsInput) => api.put<MailboxSettings>('/api/datanorm-mailbox', input), onSuccess: refresh }),
    check: useMutation({ mutationFn: () => api.post<MailboxSettings>('/api/datanorm-mailbox/check'), onSuccess: refresh }),
  }
}

/** Download adapters for the automatic fetch. */
export const useSupplierSources = () =>
  useQuery({
    queryKey: ['catalog', 'sources'] as const,
    queryFn: ({ signal }) => api.get<{ items: SupplierSourceInfo[] }>('/api/supplier-sources', undefined, signal),
    staleTime: Infinity,
  })

/** Source and daily fetch of a supplier; fetch now (admins only). */
export function useSupplierFetchMutations(supplierId: string) {
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey: ['catalog'] })
  return {
    configure: useMutation({
      mutationFn: (input: { source?: string | null; autoFetch?: boolean; mailSenders?: string }) =>
        api.patch<Supplier>(`/api/suppliers/${supplierId}`, input),
      onSuccess: refresh,
    }),
    fetchNow: useMutation({
      mutationFn: () => api.post<SupplierFetchRun>(`/api/suppliers/${supplierId}/fetch`),
      onSuccess: refresh,
    }),
  }
}

export const useArticleSearch = (q: string, supplierId: string | undefined) =>
  useQuery({
    queryKey: qk.catalog.search(q, supplierId),
    queryFn: ({ signal }) => api.get<ArticleSearchResult>('/api/catalog/articles', { q, supplierId, limit: 100 }, signal),
    enabled: q.trim().length >= 2,
    placeholderData: keepPreviousData,
  })

export const useArticle = (ref: { supplierId: string; articleNo: string } | null) =>
  useQuery({
    queryKey: ref ? qk.catalog.article(ref.supplierId, ref.articleNo) : ['catalog', 'article', 'none'],
    queryFn: ({ signal }) => api.get<Article>('/api/catalog/article', ref!, signal),
    enabled: ref !== null,
  })

export const usePriceComparison = (ref: { supplierId: string; articleNo: string } | null) =>
  useQuery({
    queryKey: ref ? qk.catalog.compare(ref.supplierId, ref.articleNo) : ['catalog', 'compare', 'none'],
    queryFn: ({ signal }) => api.get<PriceComparison>('/api/catalog/compare', ref!, signal),
    enabled: ref !== null,
  })

export type { DocumentSummary }

// ---------- Import (administration) ----------

/** Import log of the catalogs (newest 50); polls while an import runs in the background. */
export const useCatalogImports = () =>
  useQuery({
    queryKey: qk.catalog.imports,
    queryFn: ({ signal }) => api.get<{ items: CatalogImport[] }>('/api/catalog/imports', undefined, signal),
    refetchInterval: (query) => (query.state.data?.items.some((i) => i.status === 'running') ? 1500 : false),
  })

export const useDiscountGroups = (supplierId: string | null) =>
  useQuery({
    queryKey: ['catalog', 'discount-groups', supplierId] as const,
    queryFn: ({ signal }) => api.get<{ items: DiscountGroup[] }>(`/api/suppliers/${supplierId}/discount-groups`, undefined, signal),
    enabled: Boolean(supplierId),
  })

/** Portal login of a supplier without the password (admins only). */
export const useSupplierAccount = (supplierId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['catalog', 'account', supplierId] as const,
    queryFn: ({ signal }) => api.get<SupplierAccount | null>(`/api/suppliers/${supplierId}/account`, undefined, signal),
    enabled,
  })

export function useSupplierAccountMutations(supplierId: string) {
  const client = useQueryClient()
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['catalog', 'account', supplierId] })
    void client.invalidateQueries({ queryKey: qk.catalog.suppliers })
  }
  return {
    save: useMutation({
      mutationFn: (input: SupplierAccountInput) => api.put<SupplierAccount>(`/api/suppliers/${supplierId}/account`, input),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: () => api.delete<{ deleted: boolean }>(`/api/suppliers/${supplierId}/account`),
      onSuccess: refresh,
    }),
    /** Signs in at the portal with the form's values (or the stored ones); saves nothing. */
    test: useMutation({
      mutationFn: (input: { loginUrl?: string; username?: string; password?: string }) =>
        api.post<LoginTestResult>(`/api/suppliers/${supplierId}/account/test`, input),
    }),
  }
}

export function useImportMutations() {
  const client = useQueryClient()
  return {
    /** Old app's export; `dryRun` only reports (nothing is written). */
    legacy: useMutation({
      mutationFn: (input: { dump: unknown; dryRun: boolean }) => api.post<LegacyImportReport>('/api/import/legacy', input),
      onSuccess: (report) => {
        if (!report.dryRun) void client.invalidateQueries({ queryKey: qk.documents.all })
      },
    }),
    createSupplier: useMutation({
      mutationFn: (name: string) => api.post<Supplier>('/api/suppliers', { name }),
      onSuccess: () => void client.invalidateQueries({ queryKey: qk.catalog.suppliers }),
    }),
    /** Datanorm ZIP or file; answers at once, the import runs in the background (see `useCatalogImports`). */
    catalog: useMutation({
      mutationFn: ({ supplierId, file, mode }: { supplierId: string; file: File; mode: 'auto' | 'full' | 'changes' }) => {
        const form = new FormData()
        form.set('file', file)
        form.set('mode', mode)
        return api.post<CatalogImport>(`/api/suppliers/${supplierId}/catalog-imports`, form)
      },
      onSuccess: () => {
        void client.invalidateQueries({ queryKey: qk.catalog.imports })
        void client.invalidateQueries({ queryKey: qk.catalog.suppliers })
      },
    }),
    discountGroups: useMutation({
      mutationFn: ({ supplierId, text, replace }: { supplierId: string; text: string; replace: boolean }) =>
        api.put<{ items: DiscountGroup[] }>(`/api/suppliers/${supplierId}/discount-groups`, { text, replace }),
      onSuccess: () => void client.invalidateQueries({ queryKey: ['catalog'] }),
    }),
  }
}
