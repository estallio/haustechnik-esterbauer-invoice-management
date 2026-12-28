// Read-only settings tools.
import { z } from 'zod'
import { getCompanySettings, getNumberRanges } from '../../services/settings.ts'
import { CompanySettingsSchema, NumberRangesOutSchema } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'

/** Every filled field as „name: value“ (the model often gets only the text, not the structured result). */
const companyText = (company: object) =>
  `Firmendaten:\n${Object.entries(company)
    .filter(([, value]) => typeof value === 'string' && value.trim() !== '')
    .map(([key, value]) => `- ${key}: ${String(value).trim().replace(/\s*\n\s*/g, ', ')}`)
    .join('\n')}`

export const settingsTools: ToolModule = (server, ctx) => {
  defineTool(
    server,
    {
      name: 'get_company_settings',
      title: 'Firmendaten',
      description: 'Liefert die Firmendaten (Absender im PDF: Name, Anschrift, UID, Bank, …). `company` ist null, wenn noch nichts hinterlegt ist.',
      input: z.object({}),
      output: z.object({ company: CompanySettingsSchema.nullable() }),
      readOnly: true,
    },
    async () => {
      const company = await getCompanySettings(ctx)
      return { data: { company }, text: company ? companyText(company) : 'Es sind noch keine Firmendaten hinterlegt.' }
    },
  )

  defineTool(
    server,
    {
      name: 'get_number_ranges',
      title: 'Nummernkreise',
      description:
        'Liefert die Nummernkreise für Angebote, Rechnungen und Kunden (Platzhalter {YYYY}, {YY}, {SEQ}, {SEQ:n}; z. B. {YYYY}-{SEQ:3} → 2027-018) ' +
        'und wann Belegnummern vergeben werden (`assignOn`: create = beim Anlegen, issue = beim Ausstellen; Standard: Angebote beim Anlegen, Rechnungen beim Ausstellen).',
      input: z.object({}),
      output: NumberRangesOutSchema,
      readOnly: true,
    },
    async () => {
      const ranges = await getNumberRanges(ctx)
      const when = (assignOn: 'create' | 'issue') => (assignOn === 'create' ? 'beim Anlegen' : 'beim Ausstellen')
      return {
        data: ranges,
        text: `Angebote: ${ranges.OFFER.pattern} (${when(ranges.OFFER.assignOn)}), Rechnungen: ${ranges.INVOICE.pattern} (${when(ranges.INVOICE.assignOn)}), Kunden: ${ranges.CUSTOMER.pattern}`,
      }
    },
  )
}
