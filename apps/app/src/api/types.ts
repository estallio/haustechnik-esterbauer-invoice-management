// Response/input types of the REST API, taken from the API's own zod schemas (type-only, erased at build time) so the
// frontend never drifts from the server. Domain types and calculations come from @hte/shared.
export type {
  Customer,
  CustomerInput,
  CustomerOverview,
  CustomerUpdateInput,
  DocumentChecksResult,
  DocumentDeleteResult,
  DocumentListResult,
  DocumentResult,
  DocumentSummary,
  DocumentUpdateInput,
  FileInfo,
  ItemSearchResult,
  LegacyImportReport,
  NumberRangesUpdate,
  Site,
  SiteInput,
  StoredDocument,
} from '@hte/api/schemas'
export type {
  Article,
  ArticleSearchResult,
  CatalogImport,
  DiscountGroup,
  PriceComparison,
  Supplier,
  SupplierAccount,
  SupplierAccountInput,
  SupplierDataStatus,
  SupplierFetchRun,
  SupplierSourceInfo,
  LoginTestResult,
  MailboxMessage,
  MailboxSettings,
  MailboxSettingsInput,
} from '@hte/api/catalog-schemas'
export type { DocumentMail, DocumentMailDraft, DocumentMailInput, MailAccount, MailAccountInput, MailAccountTest } from '@hte/api/mail-schemas'
export type { Check, Company, DocumentType, NumberRanges } from '@hte/shared'

/** `/api/me` */
export interface Me {
  id: string
  email: string
  name: string
  role: 'admin' | 'user'
  authMethod: 'session' | 'api_key'
}

export interface Paged<T> {
  items: T[]
  total: number
  limit: number
  offset: number
}
