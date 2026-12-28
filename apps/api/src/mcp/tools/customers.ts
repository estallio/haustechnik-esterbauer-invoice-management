// Customer master data tools: customers, their sites (Standorte) and an overview.
import { formatDate, formatMoney } from '@hte/shared'
import { z } from 'zod'
import { customerOverview } from '../../services/analysis.ts'
import { createCustomer, getCustomer, listCustomers } from '../../services/customers.ts'
import {
  CustomerInputSchema,
  CustomerListFilterSchema,
  CustomerListResultSchema,
  CustomerOverviewSchema,
  CustomerSchema,
  SiteInputSchema,
  SiteListSchema,
  SiteSchema,
  SiteUpdateInputSchema,
} from '../../services/schemas.ts'
import type { Customer, Site } from '../../services/schemas.ts'
import { createSite, listSites, updateSite } from '../../services/sites.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'
import { documentLine, firstLine } from './format.ts'

const customerIdField = z.string().min(1).describe('ID des Kunden (aus search_customers)')

const siteLine = (site: Site) => `${site.name}${site.address ? ` · ${site.address.replace(/\n/g, ', ')}` : ''} [id: ${site.id}]`

const customerLine = (c: Customer) =>
  `${c.customerNumber ? `${c.customerNumber} · ` : ''}${firstLine(c.name)}${c.isBusiness ? ' (Firma)' : ''}${c.uid ? ` · UID ${c.uid}` : ''} [id: ${c.id}]`

/** Everything about the customer as text (the model often gets only the text, not the structured result). */
const customerDetailText = (c: Customer) =>
  [
    customerLine(c),
    c.address && `Anschrift: ${c.address.trim().replace(/\s*\n\s*/g, ', ')}`,
    c.phone && `Telefon: ${c.phone}`,
    c.email && `E-Mail: ${c.email}`,
    c.notes.trim() && `Notizen: ${c.notes.trim()}`,
  ]
    .filter(Boolean)
    .join('\n')

export const customerTools: ToolModule = (server, ctx) => {
  defineTool(
    server,
    {
      name: 'search_customers',
      title: 'Kunden suchen',
      description: 'Sucht im Kundenstamm (alle Wörter in Name, Kundennummer, Anschrift, E-Mail). Ohne `q` werden alle Kunden alphabetisch geliefert.',
      input: CustomerListFilterSchema,
      output: CustomerListResultSchema,
      readOnly: true,
    },
    async (args) => {
      const result = await listCustomers(ctx, args)
      const lines = result.items.map((c) => `- ${customerLine(c)}`)
      return { data: result, text: `${result.total} Kunden gefunden${lines.length ? `:\n${lines.join('\n')}` : '.'}` }
    },
  )

  defineTool(
    server,
    {
      name: 'get_customer',
      title: 'Kunde laden',
      description: 'Lädt einen Kunden aus dem Kundenstamm.',
      input: z.object({ id: z.string().min(1).describe('ID des Kunden (aus search_customers)') }),
      output: z.object({ customer: CustomerSchema }),
      readOnly: true,
    },
    async ({ id }) => {
      const customer = await getCustomer(ctx, id)
      return { data: { customer }, text: customerDetailText(customer) }
    },
  )

  defineTool(
    server,
    {
      name: 'create_customer',
      title: 'Kunde anlegen',
      description:
        'Legt einen Kunden im Kundenstamm an. Vorher mit search_customers prüfen, ob es ihn schon gibt. ' +
        '`isBusiness` = Unternehmen (nur diese haben eine UID). Die Kundennummer vergibt das System aus dem Nummernkreis ' +
        '(z. B. K-0001); eine eigene Nummer ist möglich, muss aber eindeutig sein.',
      input: CustomerInputSchema,
      output: z.object({ customer: CustomerSchema }),
    },
    async (args) => {
      const customer = await createCustomer(ctx, args)
      return { data: { customer }, text: `Kunde angelegt: ${customerLine(customer)}` }
    },
  )

  defineTool(
    server,
    {
      name: 'customer_overview',
      title: 'Kundenübersicht',
      description:
        'Überblick über einen Kunden: Angebote und Rechnungen je Status, offene Rechnungen („Wartet auf Zahlung“) mit Summen, ' +
        'verrechnete/bezahlte Beträge, Standorte, Anzahl Dateien, letzte Belege und letzte Aktivität. Nur verknüpfte Belege (customerId).',
      input: z.object({ customerId: customerIdField }),
      output: CustomerOverviewSchema,
      readOnly: true,
    },
    async ({ customerId }) => {
      const o = await customerOverview(ctx, customerId)
      const lines = [
        customerLine(o.customer),
        `Angebote: ${o.offers.count} (beim Kunden: ${formatMoney(o.offers.openGrossCents)} brutto), Rechnungen: ${o.invoices.count} ` +
          `(verrechnet ${formatMoney(o.invoices.invoicedGrossCents)}, bezahlt ${formatMoney(o.invoices.paidGrossCents)}, offen ${formatMoney(o.invoices.openGrossCents)}).`,
        o.openInvoices.length ? `Offene Rechnungen:\n${o.openInvoices.map((doc) => `- ${documentLine(doc)}`).join('\n')}` : 'Keine offenen Rechnungen.',
        o.sites.length ? `Standorte:\n${o.sites.map((site) => `- ${siteLine(site)}`).join('\n')}` : 'Keine Standorte.',
        `Dateien: ${o.fileCount}. Letzte Aktivität: ${formatDate(o.lastActivityAt.slice(0, 10))}.`,
      ]
      return { data: o, text: lines.join('\n') }
    },
  )

  defineTool(
    server,
    {
      name: 'list_customer_sites',
      title: 'Standorte eines Kunden',
      description: 'Listet die Standorte (Baustellen/Adressen) eines Kunden. Belege verwenden einen Standort per `siteId`.',
      input: z.object({ customerId: customerIdField }),
      output: SiteListSchema,
      readOnly: true,
    },
    async ({ customerId }) => {
      const result = await listSites(ctx, customerId)
      return {
        data: result,
        text: result.items.length ? `${result.items.length} Standorte:\n${result.items.map((site) => `- ${siteLine(site)}`).join('\n')}` : 'Keine Standorte.',
      }
    },
  )

  defineTool(
    server,
    {
      name: 'create_customer_site',
      title: 'Standort anlegen',
      description: 'Legt einen Standort (Baustelle/Adresse) für einen Kunden an. Vorher mit list_customer_sites prüfen, ob es ihn schon gibt.',
      input: SiteInputSchema.extend({ customerId: customerIdField }),
      output: z.object({ site: SiteSchema }),
    },
    async ({ customerId, ...input }) => {
      const site = await createSite(ctx, customerId, input)
      return { data: { site }, text: `Standort angelegt: ${siteLine(site)}` }
    },
  )

  defineTool(
    server,
    {
      name: 'update_customer_site',
      title: 'Standort ändern',
      description: 'Ändert die übergebenen Felder eines Standorts. Belege behalten ihre Momentaufnahme des Standorts.',
      input: SiteUpdateInputSchema.extend({ customerId: customerIdField, siteId: z.string().min(1).describe('ID des Standorts') }),
      output: z.object({ site: SiteSchema }),
    },
    async ({ customerId, siteId, ...input }) => {
      const site = await updateSite(ctx, customerId, siteId, input)
      return { data: { site }, text: `Standort geändert: ${siteLine(site)}` }
    },
  )
}
