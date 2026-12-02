// Read-only settings tools.
import { z } from 'zod'
import { getCompanySettings, getNumberRanges } from '../../services/settings.ts'
import { CompanySettingsSchema, NumberRangesOutSchema } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'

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
      return { data: { company }, text: company ? 'Firmendaten geladen.' : 'Es sind noch keine Firmendaten hinterlegt.' }
    },
  )

  defineTool(
    server,
    {
      name: 'get_number_ranges',
      title: 'Nummernkreise',
      description:
        'Liefert das Nummernmuster für Angebote und Rechnungen (Platzhalter {YYYY}, {YY}, {SEQ}, {SEQ:n}; z. B. {YYYY}-{SEQ:3} → 2027-018). ' +
        'Nummern werden beim Anlegen automatisch vergeben.',
      input: z.object({}),
      output: NumberRangesOutSchema,
      readOnly: true,
    },
    async () => {
      const ranges = await getNumberRanges(ctx)
      return { data: ranges, text: `Angebote: ${ranges.OFFER.pattern}, Rechnungen: ${ranges.INVOICE.pattern}` }
    },
  )
}
