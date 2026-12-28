// Catalog tools: search the wholesalers' Datanorm catalogs, load an article, compare purchase prices, list suppliers.
// Read-only – importing catalogs and changing conditions is done by people in the app.
import { formatMoney, formatPercent } from '@hte/shared'
import { z } from 'zod'
import { articlePosition, comparePrices, getArticle, listSuppliers, searchArticles } from '../../services/catalog.ts'
import {
  ArticlePositionInputSchema,
  ArticlePositionSchema,
  ArticleRefSchema,
  ArticleSchema,
  ArticleSearchFilterSchema,
  ArticleSearchResultSchema,
  PriceComparisonSchema,
  SupplierListSchema,
} from '../../services/catalogSchemas.ts'
import type { Article, Supplier } from '../../services/catalogSchemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'

const money = (cents: number | null) => (cents === null ? '–' : formatMoney(cents))

/** One line per article: what the installer needs to choose and price a position. */
export function articleLine(a: Article): string {
  const text = [a.shortText1, a.shortText2].filter(Boolean).join(' ')
  const unknown = a.purchasePriceCents === null && a.listPriceCents === null
  const price = unknown
    ? 'Preis unbekannt'
    : a.priceKind === 'net'
      ? `Netto ${money(a.purchasePriceCents)}`
      : `Liste ${money(a.listPriceCents)} · EK ${a.purchasePriceCents === null ? `– (Rabattgruppe ${a.discountGroup || '?'} fehlt)` : `${money(a.purchasePriceCents)} (−${formatPercent(a.discountPercent ?? 0)} %)`}`
  const promo = a.promo?.active ? ` · Aktion ${money(a.promo.priceCents)} bis ${a.promo.validTo ?? 'offen'}` : ''
  return `${a.supplierName} ${a.articleNo}: ${text} – ${price} je ${a.catalogUnit || 'Einheit'}${promo}${a.ean ? ` · EAN ${a.ean}` : ''}${a.deleted ? ' · GELÖSCHT' : ''}`
}

const supplierLine = (s: Supplier) =>
  `${s.name}: ${s.articleCount} Artikel, ${s.discountGroupCount} Rabattgruppen${s.lastImport ? `, letzter Import ${s.lastImport.catalogDate ?? s.lastImport.startedAt.slice(0, 10)} (${s.lastImport.status})` : ', noch kein Import'} [id: ${s.id}]`

export const catalogTools: ToolModule = (server, ctx) => {
  defineTool(
    server,
    {
      name: 'search_articles',
      title: 'Artikel in Katalogen suchen',
      description:
        'Sucht in den Datanorm-Katalogen der Großhändler (alle Wörter in Artikelnummer, Kurztext, Matchcode oder EAN). ' +
        'Liefert Listenpreis und Einkaufspreis (Liste minus eigene Rabattgruppe) je Einheit (catalogUnit, z. B. „Stk“ oder „100 Stk“). Einkaufspreise sind intern ' +
        'und gehören nie auf Angebot oder Rechnung.',
      input: ArticleSearchFilterSchema,
      output: ArticleSearchResultSchema,
      readOnly: true,
    },
    async (args) => {
      const result = await searchArticles(ctx, args)
      const lines = result.items.map((a) => `- ${articleLine(a)} [supplierId: ${a.supplierId}]`)
      return {
        data: result,
        text: lines.length ? `${lines.join('\n')}${result.hasMore ? '\n… weitere Treffer (offset erhöhen oder Suche verfeinern)' : ''}` : 'Keine Artikel gefunden.',
      }
    },
  )

  defineTool(
    server,
    {
      name: 'get_article',
      title: 'Katalogartikel laden',
      description: 'Lädt einen Katalogartikel mit Langtext, Warengruppe, Preisen und Aktionspreis.',
      input: ArticleRefSchema,
      output: z.object({ article: ArticleSchema }),
      readOnly: true,
    },
    async (ref) => {
      const article = await getArticle(ctx, ref)
      const texts = [article.extraText, article.longText].filter(Boolean).join('\n')
      return { data: { article }, text: `${articleLine(article)}${article.groupName ? `\nWarengruppe: ${article.groupName}` : ''}${texts ? `\n${texts}` : ''}` }
    },
  )

  defineTool(
    server,
    {
      name: 'compare_prices',
      title: 'Preise bei allen Händlern vergleichen',
      description:
        'Sucht denselben Artikel (gleiche EAN) bei allen Großhändlern und sortiert nach Einkaufspreis; der erste mit ' +
        'bekanntem Einkaufspreis ist der günstigste. Ohne EAN wird nicht geraten (nur der Artikel selbst).',
      input: ArticleRefSchema,
      output: PriceComparisonSchema,
      readOnly: true,
    },
    async (ref) => {
      const comparison = await comparePrices(ctx, ref)
      const lines = comparison.offers.map((a, i) => `${i === comparison.cheapestIndex ? '★' : '-'} ${articleLine(a)}`)
      return {
        data: comparison,
        text: `${comparison.ean ? `EAN ${comparison.ean}` : 'Keine EAN – kein Vergleich möglich'}:\n${lines.join('\n')}`,
      }
    },
  )

  defineTool(
    server,
    {
      name: 'list_suppliers',
      title: 'Lieferanten',
      description: 'Großhändler mit Katalogstand (Artikelanzahl, Rabattgruppen, letzter Import).',
      input: z.object({}),
      output: SupplierListSchema,
      readOnly: true,
    },
    async () => {
      const result = await listSuppliers(ctx)
      return { data: result, text: result.items.length ? result.items.map((s) => `- ${supplierLine(s)}`).join('\n') : 'Noch keine Lieferanten angelegt.' }
    },
  )

  defineTool(
    server,
    {
      name: 'article_to_position',
      title: 'Position aus Katalogartikel',
      description:
        'Baut aus einem Katalogartikel eine fertige Position (Titel, Text, Einheit, Preis) samt interner Preisherkunft ' +
        '(Lieferant, Listen- und Einkaufspreis, Stand). Preisarten: Listenpreis, unsichtbarer Rabatt, sichtbarer Rabatt, ' +
        'Aufschlag auf den Einkaufspreis oder eigener Preis. Ändert keinen Beleg – die Position mit update_document bzw. ' +
        'create_document in `items` einfügen. Liefert auch die Marge.',
      input: ArticlePositionInputSchema,
      output: ArticlePositionSchema,
      readOnly: true,
    },
    async (input) => {
      const result = await articlePosition(ctx, input)
      const p = result.position
      const m = result.margin
      const discount = p.discountPercent ? ` − ${formatPercent(p.discountPercent)} % (sichtbar)` : ''
      const margin = m ? ` · Marge ${money(m.marginCents)} je Einheit (${m.marginPercent === null ? '–' : formatPercent(m.marginPercent)} %)${m.belowListPercent ? `, ${formatPercent(m.belowListPercent)} % unter Liste` : ''}` : ' · Einkaufspreis unbekannt'
      const unit = p.priceSource.unitQuantity ? ` (${p.text.split('\n').at(-1)})` : ''
      return { data: result, text: `${p.quantity} × ${p.title}${unit}: ${money(p.unitPriceCents)}${discount}${margin}` }
    },
  )
}
