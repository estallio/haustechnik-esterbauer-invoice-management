// Customer master data tools.
import { z } from 'zod'
import { createCustomer, getCustomer, listCustomers } from '../../services/customers.ts'
import { CustomerInputSchema, CustomerListFilterSchema, CustomerListResultSchema, CustomerSchema } from '../../services/schemas.ts'
import type { Customer } from '../../services/schemas.ts'
import { defineTool } from '../tool.ts'
import type { ToolModule } from '../tool.ts'
import { firstLine } from './format.ts'

const customerLine = (c: Customer) =>
  `${c.customerNumber ? `${c.customerNumber} · ` : ''}${firstLine(c.name)}${c.isBusiness ? ' (Firma)' : ''}${c.uid ? ` · UID ${c.uid}` : ''} [id: ${c.id}]`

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
      return { data: { customer }, text: customerLine(customer) }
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
}
