// Assistant operations that restructure or reuse items: group a flat document, copy items/texts from another document,
// set the document discount. The pure logic is in @hte/shared (`items.ts`); every change is saved through
// `updateDocument`, so the same rules apply as for any edit (version check, agents only on drafts that were never
// issued, checks in the result).
import { copyItems, groupItems } from '@hte/shared'
import type { ServiceContext } from './context.ts'
import { getDocument, toDomainDocument, updateDocument } from './documents.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { CopyItemsInputSchema, DiscountInputSchema, GroupItemsInputSchema } from './schemas.ts'
import type { CopyItemsInput, DiscountInput, DocumentResult, GroupItemsInput } from './schemas.ts'

/** Runs pure item logic; its errors (German messages) become validation errors. */
function attempt<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError('validation_error', (error as Error).message, { cause: error })
  }
}

/**
 * Turns a document without groups into one with groups: groups from `groups` (title + position IDs) or one group with
 * all positions; unassigned positions go into a group `defaultTitle` („Allgemein“). Positions keep their IDs and order.
 */
export async function groupDocumentItems(ctx: ServiceContext, id: string, input: GroupItemsInput): Promise<DocumentResult> {
  const data = parseOrThrow(GroupItemsInputSchema, input, 'Gruppen')
  const document = toDomainDocument(await getDocument(ctx, id))
  const items = attempt(() =>
    groupItems(document.items, {
      ...(data.groups ? { groups: data.groups } : {}),
      ...(data.defaultTitle !== undefined ? { defaultTitle: data.defaultTitle } : {}),
    }),
  )
  return updateDocument(ctx, id, { version: data.version, items })
}

/**
 * Copies items (groups with their positions, positions, alternatives as positions) and optionally the intro/closing
 * text of another document into this one (new IDs). Alternatives are copied into offers by default, not into invoices.
 */
export async function copyItemsFromDocument(ctx: ServiceContext, id: string, input: CopyItemsInput): Promise<DocumentResult> {
  const data = parseOrThrow(CopyItemsInputSchema, input, 'Übernehmen')
  const target = toDomainDocument(await getDocument(ctx, id))
  const source = toDomainDocument(await getDocument(ctx, data.sourceId))
  const copied = attempt(() =>
    copyItems(source.items, {
      ...(data.itemIds ? { itemIds: data.itemIds } : {}),
      includeAlternatives: data.includeAlternatives ?? target.type === 'OFFER',
    }),
  )
  const at = Math.min(data.insertAt ?? target.items.length, target.items.length)
  const items = [...target.items.slice(0, at), ...copied, ...target.items.slice(at)]
  return updateDocument(ctx, id, {
    version: data.version,
    items,
    ...(data.copyTexts?.headerText ? { headerText: source.headerText } : {}),
    ...(data.copyTexts?.footerText ? { footerText: source.footerText } : {}),
  })
}

/** Sets the document discount (percent before VAT). */
export async function setDocumentDiscount(ctx: ServiceContext, id: string, input: DiscountInput): Promise<DocumentResult> {
  const data = parseOrThrow(DiscountInputSchema, input, 'Rabatt')
  return updateDocument(ctx, id, { version: data.version, discountPercent: data.discountPercent })
}
