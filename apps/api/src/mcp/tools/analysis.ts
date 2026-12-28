// Read-only assistant tools: gaps in the number ranges and a search for reusable positions/alternatives/texts.
import { DOCUMENT_TYPE_LABELS, formatDate, formatMoney, formatQuantity, parseDocumentNumber, unitText } from '@hte/shared'
import { findNumberGaps, searchItems } from '../../services/analysis.ts'
import { ItemSearchInputSchema, ItemSearchResultSchema, NumberGapsInputSchema, NumberGapsResultSchema } from '../../services/schemas.ts'
import type { ItemHit } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'
import { numberRangesText } from './format.ts'

const KIND_LABELS: Record<ItemHit['kind'], string> = {
  POSITION: 'Position',
  ALTERNATIVE: 'Alternative',
  GROUP: 'Gruppe',
  HEADER_TEXT: 'Einleitungstext',
  FOOTER_TEXT: 'Schlusstext',
}

function hitLine(hit: ItemHit): string {
  const source = `${DOCUMENT_TYPE_LABELS[hit.documentType]} ${hit.documentNumber ?? '(Entwurf)'} vom ${formatDate(hit.documentDate)}, ${hit.customerName || 'ohne Kunde'}`
  const price =
    hit.unitPriceCents === null || hit.quantity === null || hit.unit === null
      ? ''
      : ` · ${formatQuantity(hit.quantity)} ${unitText(hit.unit, hit.quantity)} à ${formatMoney(hit.unitPriceCents)}${hit.discountPercent ? ` −${hit.discountPercent} %` : ''}`
  const title = hit.title ? `„${hit.title}“` : ''
  const snippet = hit.snippet && hit.snippet !== hit.title ? ` – ${hit.snippet}` : ''
  return `${KIND_LABELS[hit.kind]} ${title}${price}${snippet} (${source}) [documentId: ${hit.documentId}${hit.itemId ? `, itemId: ${hit.itemId}` : ''}]`
}

export const analysisTools: ToolModule = (server, ctx) => {
  defineTool(
    server,
    {
      name: 'find_number_gaps',
      title: 'Nummernlücken finden',
      description:
        'Findet fehlende bzw. übersprungene Nummern eines Nummernkreises (Standard: Rechnungen) je Jahr: Nummern unterhalb der höchsten, ' +
        'die nie vergeben wurden (`missing`; bei sehr vielen nur die ersten, dann `missingTruncated` und Gesamtzahl in `missingCount`), ausgestellte Nummern, deren Beleg später gelöscht wurde (`deleted`, mit Zeitpunkt und ' +
        'Begründung aus dem Protokoll), und durch Umnummerieren ersetzte Nummern (`retired`). Ändert nichts.',
      input: NumberGapsInputSchema,
      output: NumberGapsResultSchema,
      readOnly: true,
    },
    async (args) => {
      const result = await findNumberGaps(ctx, args)
      const seq = (number: string) => parseDocumentNumber(result.pattern, number)?.seq ?? null
      const lines = result.years.map((year) => {
        const parts = [`${year.year ?? 'ohne Jahr'}: bis ${year.lastNumber}, ${year.inUse} Nummern vergeben`]
        const truncated = year.missingTruncated
          ? ` … (Liste gekürzt: insgesamt ${year.missingCount.toLocaleString('de-AT')} fehlend – vermutlich eine vertippte Nummer)`
          : ''
        parts.push(year.missing.length ? `fehlend: ${numberRangesText(year.missing, seq)}${truncated}` : 'keine Lücken')
        if (year.deleted.length) {
          parts.push(`ausgestellt und gelöscht: ${year.deleted.map((d) => `${d.number}${d.reason ? ` („${d.reason}“)` : ''}`).join(', ')}`)
        }
        if (year.retired.length) parts.push(`umnummeriert: ${year.retired.map((r) => `${r.number} → ${r.currentNumber ?? '–'}`).join(', ')}`)
        return `- ${parts.join('; ')}`
      })
      const label = DOCUMENT_TYPE_LABELS[result.type]
      const text =
        (lines.length ? `${label}snummern (${result.pattern}):\n${lines.join('\n')}` : `Keine ${label}snummern vergeben.`) +
        (result.unmatched.length ? `\nNicht im Muster: ${result.unmatched.join(', ')}` : '')
      return { data: result, text }
    },
  )

  defineTool(
    server,
    {
      name: 'search_items',
      title: 'Positionen suchen (Wiederverwendung)',
      description:
        'Durchsucht Positionen, Alternativen, Gruppentitel sowie Einleitungs- und Schlusstexte ALLER Belege (neueste zuerst) – um Positionen ' +
        'mit bewährten Texten und Preisen vorzuschlagen und wiederzuverwenden. Jeder Treffer nennt Preis, Menge, Einheit und den Quellbeleg ' +
        '(`documentId`, `itemId`); übernehmen mit copy_items. Beträge in Cent.',
      input: ItemSearchInputSchema,
      output: ItemSearchResultSchema,
      readOnly: true,
    },
    async (args) => {
      const result = await searchItems(ctx, args)
      const text = result.items.length
        ? `${result.items.length}${result.truncated ? '+' : ''} Treffer:\n${result.items.map((hit) => `- ${hitLine(hit)}`).join('\n')}`
        : 'Keine Treffer.'
      return { data: result, text }
    },
  )
}
