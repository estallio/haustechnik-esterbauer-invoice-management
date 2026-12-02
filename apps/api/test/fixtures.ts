import sampleV2 from '../../pdf/templates/sample-v2.json' with { type: 'json' }
import { documentFromSample } from '../../../packages/shared/src/__fixtures__/sample.ts'
import type { DocumentCreateInput } from '../src/services/schemas.ts'

/** Create input from `apps/pdf/templates/sample-v2.json` (offer 2027-018, gross 27.769,26 €), without number. */
export function sampleOfferInput(): Extract<DocumentCreateInput, { type: 'OFFER' }> {
  const doc = documentFromSample(sampleV2)
  if (doc.type !== 'OFFER') throw new Error('sample-v2 is an offer')
  const { id: _id, number: _n, createdAt: _c, updatedAt: _u, exportedAt: _e, sourceDocumentId: _s, ...input } = doc
  return input
}

export const sampleTotals = {
  positionsSumCents: 2_435_900,
  discountCents: 121_795,
  netCents: 2_314_105,
  vatCents: 462_821,
  grossCents: 2_776_926,
}
