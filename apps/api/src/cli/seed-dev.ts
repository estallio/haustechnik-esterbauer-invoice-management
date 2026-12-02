// DEVELOPMENT ONLY: fills a local database with an admin user and test data (company placeholder data, customers with
// sites, offers/invoices from the Typst samples, a small synthetic supplier catalog).
//
//   pnpm --filter @hte/api seed:dev        (stop `dev:local` first – PGlite allows one process per directory)
//
// Uses the `dev:local` defaults (DATABASE_URL=pglite:./data/pglite, …), overridable by the environment.
// Login: HTE_DEV_EMAIL / HTE_DEV_PASSWORD (defaults below – public, for local development only).
// Domain data is only created if the database has no customers yet; the user is created if missing.
// Start over: stop the API, delete `apps/api/data/pglite` (and `data/files`), run seed:dev again.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { TypstDocumentDataSchema, eurosToCents } from '@hte/shared'
import type { TypstAlternative } from '@hte/shared'
import { count } from 'drizzle-orm'
import { zipSync } from 'fflate'
import { createAuth } from '../auth.ts'
import { openDatabase } from '../db/client.ts'
import { customers as customersTable } from '../db/schema/index.ts'
import { DEV_LOCAL_DEFAULTS, applyDevLocalDefaults } from '../dev-local.ts'
import { loadEnv } from '../env.ts'
import {
  LocalFileStorage,
  convertOffer,
  createCustomer,
  createDocument,
  createSite,
  createSupplier,
  issueDocument,
  setDiscountGroups,
  startCatalogImport,
  updateAppSettings,
  updateCompanySettings,
  updateDocument,
  uploadFile,
} from '../services/index.ts'
import type { DocumentCreateInput, ItemsInput, ServiceContext } from '../services/index.ts'
import { createUserAccount } from '../users.ts'

applyDevLocalDefaults()
const env = loadEnv()
if (env.NODE_ENV === 'production') throw new Error('seed:dev is for development only.')

/** DEVELOPMENT ONLY – documented defaults, never use them on a reachable server. */
const DEV_EMAIL = process.env.HTE_DEV_EMAIL || 'dev@example.at'
const DEV_PASSWORD = process.env.HTE_DEV_PASSWORD || 'dev-passwort-123'

const templates = fileURLToPath(new URL('../../../pdf/templates/', import.meta.url))
const readJson = (name: string): unknown => JSON.parse(readFileSync(`${templates}${name}`, 'utf8'))

// ---------- Typst sample → document input ----------

const line = (p: TypstAlternative) => ({
  title: p.title,
  text: p.text,
  quantity: p.amount,
  unit: p.unit,
  unitPriceCents: eurosToCents(p.price),
  discountPercent: p.discount ?? 0,
})

/** Fields shared by offers and invoices (without type/status). */
type SampleFields = Omit<Extract<DocumentCreateInput, { type: 'INVOICE' }>, 'type' | 'status'>

function documentFromSample(raw: unknown): SampleFields {
  const sample = TypstDocumentDataSchema.parse(raw)
  const items: ItemsInput = sample.positions.map((p) =>
    p.type === 'GROUP'
      ? { type: 'GROUP' as const, title: p.title }
      : { type: 'POSITION' as const, ...line(p), alternatives: p.alternatives.map(line) },
  )
  return {
    servicePeriod: sample.servicePeriod ? { kind: 'TEXT', text: sample.servicePeriod } : null,
    subject: sample.subject ?? '',
    headline: sample.headline,
    headerText: sample.headerText,
    footerText: sample.footerText,
    vatRate: sample.tax,
    discountPercent: sample.discount ?? 0,
    items,
  }
}

const position = (title: string, quantity: number, unit: 'HOURS' | 'PIECES' | 'FLAT_RATE' | 'METERS' | 'SET', euros: number, text = '') => ({
  type: 'POSITION' as const,
  title,
  text,
  quantity,
  unit,
  unitPriceCents: Math.round(euros * 100),
  discountPercent: 0,
  alternatives: [],
})

// ---------- Synthetic Datanorm catalog (format as in test/catalog.test.ts) ----------

function cp850(text: string): Uint8Array {
  const map: Record<string, number> = { ä: 0x84, ö: 0x94, ü: 0x81, Ä: 0x8e, Ö: 0x99, Ü: 0x9a, ß: 0xe1 }
  return Uint8Array.from([...text].map((ch) => map[ch] ?? ch.charCodeAt(0)))
}
const header = (info: string) => `V 171126${info.padEnd(115)}04EUR`
const article = (no: string, text1: string, text2: string, unit: string, cents: number, group: string, ean = ' ', wg = '70') => [
  `A;N;${no};00;${text1};${text2};1;0;${unit};${cents};${group};S18; ;`,
  `B;N;${no};${no.replace(/\W/g, '')}; ; ;0;0;0;${ean}; ;${wg};0;0; ; ;`,
]

const DONAU_FULL = [
  header('Artikelstamm per 17.11.2026'),
  ...article('A-100', 'Kugelhahn 1/2" Messing', 'mit Flügelgriff', 'Stk', 2490, 'R10', '4001234567890'),
  ...article('A-200', 'Thermostatkopf', 'weiß', 'Stk', 3990, 'R20', '4001234567891', '320'),
  'T;N;T1;;1;;Thermostatkopf mit Nullstellung;2;;Fühler eingebaut;',
  ...article('2125-0300', 'Pufferspeicher 300 l', 'Vlies-Isolierung, 6 Anschlüsse', 'Stk', 104706, 'R30', '9000000000301', '500'),
  ...article('2125-0310', 'Pufferspeicher 300 l', 'mit Solar-Register', 'Stk', 139412, 'R30', '9000000000310', '500'),
  ...article('2125-0500', 'Pufferspeicher 500 l', 'Vlies-Isolierung', 'Stk', 130000, 'R30', '9000000000500', '500'),
  ...article('PF-1522', 'Pressfitting Bogen 90° 22 mm', 'Kupfer, V-Kontur', 'Stk', 612, 'R10', '4001234567900'),
  ...article('PF-1528', 'Pressfitting Bogen 90° 28 mm', 'Kupfer, V-Kontur', 'Stk', 948, 'R10', '4001234567901'),
  ...article('HK-22-600', 'Kompakt-Heizkörper Typ 22', '600 × 1000 mm', 'Stk', 28950, 'R20', '4001234567910', '320'),
  ...article('WC-SR-01', 'Wand-WC spülrandlos', 'weiß, mit Softclose-Sitz', 'Stk', 38900, 'R20', '4001234567920'),
].join('\r\n')
const DONAU_GROUPS = ['S;;S18;Installation;;;', 'S;;S18;;70;Armaturen;', 'S;;S18;;320;Heizung;', 'S;;S18;;500;Speicher;'].join('\r\n')
const HOLTER_FULL = [
  header('Artikelstamm per 20.11.2026'),
  ...article('H-1', 'Kugelhahn 1/2 Zoll', '', 'Stk', 2600, 'K1', '4001234567890', '1'),
  ...article('H-300', 'Pufferspeicher 300 Liter', 'isoliert', 'Stk', 99800, 'K1', '9000000000301', '1'),
].join('\n')

// ---------- Seed ----------

const { db, close } = await openDatabase(env.DATABASE_URL)
try {
  const auth = createAuth(db, env)
  let userId: string
  try {
    const user = await createUserAccount(auth, { email: DEV_EMAIL, name: 'Martina Hofer', password: DEV_PASSWORD, role: 'admin' })
    userId = user.id
    console.log(`Benutzer angelegt: ${user.email} (${user.role})`)
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('bereits')) throw error
    const found = await (await auth.$context).internalAdapter.findUserByEmail(DEV_EMAIL.toLowerCase())
    if (!found) throw error
    userId = found.user.id
    console.log(`Benutzer ${DEV_EMAIL} gibt es schon.`)
  }

  const [existing] = await db.select({ value: count() }).from(customersTable)
  if ((existing?.value ?? 0) > 0) {
    console.log('Die Datenbank enthält schon Kunden – Testdaten werden nicht erneut angelegt.')
  } else {
    const ctx: ServiceContext = {
      db,
      userId,
      actor: { kind: 'user', role: 'admin' },
      pdf: { url: env.PDF_SERVICE_URL, timeoutMs: env.PDF_TIMEOUT_MS },
      files: { storage: new LocalFileStorage(env.FILE_STORAGE_DIR) },
    }
    const at = (date: string): ServiceContext => ({ ...ctx, now: () => new Date(`${date}T09:00:00+01:00`) })

    await updateCompanySettings(ctx, readJson('company.example.json'))
    await updateAppSettings(ctx, { agentsMayIssue: false })

    // Customers and sites
    const berger = await createCustomer(ctx, {
      name: 'Familie Anna und Thomas Berger',
      address: 'Lindenweg 12\n4060 Leonding',
      email: 'berger@example.at',
      phone: '+43 660 000 1188',
      notes: 'Schlüssel bei der Nachbarin (Nr. 14).',
    })
    const bergerHome = await createSite(ctx, berger.id, { name: 'Wohnhaus', address: 'Lindenweg 12\n4060 Leonding' })
    const huber = await createCustomer(ctx, {
      name: 'Bäckerei Huber GmbH',
      address: 'z. H. Herrn Markus Huber\nHauptplatz 3\n4020 Linz',
      isBusiness: true,
      uid: 'ATU12345678',
      email: 'office@baeckerei-huber.example.at',
      phone: '+43 732 000 300',
    })
    const huberSite = await createSite(ctx, huber.id, { name: 'Betriebsgebäude', address: 'Industriezeile 8\n4020 Linz', notes: 'Zufahrt über Hof' })
    await createSite(ctx, huber.id, { name: 'Filiale Urfahr', address: 'Hauptstraße 21\n4040 Linz' })
    const andrea = await createCustomer(ctx, { name: 'Dr. Andrea Huber', address: 'Mozartstraße 7\n4020 Linz', email: 'a.huber@example.at' })
    const gemeinde = await createCustomer(ctx, {
      name: 'Gemeinde Altenberg bei Linz',
      address: 'Marktplatz 1\n4203 Altenberg bei Linz',
      isBusiness: true,
      uid: 'ATU98765432',
    })
    const kiga = await createSite(ctx, gemeinde.id, { name: 'Kindergarten', address: 'Schulstraße 4\n4203 Altenberg bei Linz' })
    const weg = await createCustomer(ctx, { name: 'WEG Lessingstraße 14', address: 'Hausverwaltung Gruber\nLessingstraße 14\n4020 Linz' })
    const leitner = await createCustomer(ctx, { name: 'Ing. Markus Leitner', address: 'Am Anger 3\n4190 Bad Leonfelden', phone: '+43 664 000 2233' })

    // Documents
    const offerSample = documentFromSample(readJson('sample-v2.json'))
    const invoiceSample = documentFromSample(readJson('sample-v2-firmenkunde.json'))

    // Created in date order, so the numbers follow the dates.
    await createDocument(at('2026-10-14'), {
      type: 'OFFER',
      date: '2026-10-14',
      validUntil: '2026-12-31',
      status: 'SENT',
      customerId: gemeinde.id,
      siteId: kiga.id,
      subject: 'Kindergarten: Sanitärräume erneuern',
      headline: 'Angebot',
      items: [
        { type: 'GROUP', title: 'Sanitär' },
        position('Kinder-WC wandhängend, inkl. Vorwandelement', 6, 'PIECES', 640),
        position('Waschrinne Edelstahl 180 cm', 2, 'PIECES', 1890),
        { type: 'GROUP', title: 'Montage' },
        position('Montage Sanitärobjekte', 32, 'HOURS', 72),
      ],
    })
    const leitnerOffer = await createDocument(at('2026-11-10'), {
      type: 'OFFER',
      date: '2026-11-10',
      validUntil: '2026-12-31',
      customerId: leitner.id,
      subject: 'Wärmepumpe Luft/Wasser 9 kW',
      headline: 'Angebot',
      discountPercent: 3,
      items: [
        position('Luft/Wasser-Wärmepumpe 9 kW, Monoblock', 1, 'PIECES', 12890, 'inkl. Fundament und Kondensatablauf'),
        position('Pufferspeicher 300 l', 1, 'PIECES', 1032.4),
        position('Montage und Inbetriebnahme', 1, 'FLAT_RATE', 2450),
      ],
    })
    await updateDocument(ctx, leitnerOffer.document.id, { version: leitnerOffer.document.version, status: 'ACCEPTED' })
    // Offer → invoice (draft)
    await convertOffer(at('2026-12-01'), leitnerOffer.document.id, { date: '2026-12-01' })
    await createDocument(at('2026-11-24'), {
      ...offerSample,
      type: 'OFFER',
      date: '2026-11-24',
      validUntil: '2027-01-15',
      projectName: 'Heizungstausch auf Wärmepumpe und Badsanierung',
      customerId: berger.id,
      siteId: bergerHome.id,
    })
    await createDocument(at('2026-11-30'), {
      ...invoiceSample,
      type: 'INVOICE',
      date: '2026-11-30',
      customerId: huber.id,
      siteId: huberSite.id,
    })

    // Invoices waiting for payment / paid: issued when the PDF service runs, otherwise with a manual number.
    const pdfAvailable = await fetch(`${env.PDF_SERVICE_URL}/health`, { signal: AbortSignal.timeout(1500) })
      .then((res) => res.ok)
      .catch(() => false)
    const invoices: { date: string; customerId: string; subject: string; status: 'SENT' | 'PAID'; number: string; items: ItemsInput }[] = [
      {
        date: '2026-10-02',
        customerId: weg.id,
        subject: 'Strangsanierung Steigleitungen',
        status: 'SENT',
        number: '2026-041',
        items: [position('Steigleitung Kupfer 28 mm erneuern', 48, 'METERS', 86), position('Arbeitszeit Monteur', 120, 'HOURS', 68)],
      },
      {
        date: '2026-11-05',
        customerId: andrea.id,
        subject: 'Thermostatventile tauschen (12 Stück)',
        status: 'PAID',
        number: '2026-044',
        items: [position('Thermostatkopf tauschen', 12, 'PIECES', 72.5)],
      },
      {
        date: '2026-11-18',
        customerId: andrea.id,
        subject: 'Wartung Gas-Brennwerttherme',
        status: 'SENT',
        number: '2026-047',
        items: [position('Wartung Gas-Brennwerttherme', 1, 'FLAT_RATE', 155.42)],
      },
    ]
    for (const invoice of invoices) {
      const created = await createDocument(at(invoice.date), {
        type: 'INVOICE',
        date: invoice.date,
        customerId: invoice.customerId,
        subject: invoice.subject,
        headline: 'Rechnung',
        servicePeriod: { kind: 'DATE', date: invoice.date },
        items: invoice.items,
        ...(pdfAvailable ? {} : { number: invoice.number, status: invoice.status }),
      })
      if (!pdfAvailable) continue
      try {
        const issued = await issueDocument(at(invoice.date), created.document.id)
        if (invoice.status === 'PAID') await updateDocument(ctx, created.document.id, { version: issued.document.version, status: 'PAID' })
      } catch (error) {
        console.warn(`Ausstellen von ${invoice.subject} fehlgeschlagen (${error instanceof Error ? error.message : String(error)}) – manuelle Nummer.`)
        await updateDocument(ctx, created.document.id, { version: created.document.version, number: invoice.number, status: invoice.status })
      }
    }

    // A file at a customer
    await uploadFile(ctx, { customerId: berger.id }, {
      filename: 'Notiz-Besichtigung.txt',
      contentType: 'text/plain',
      data: new TextEncoder().encode('Besichtigung 20.11.2026: Heizraum im Keller, Kamin vorhanden, Bad im OG.\n'),
    })

    // Supplier catalogs (small synthetic Datanorm excerpt – never a full catalog in PGlite)
    const donau = await createSupplier(ctx, { name: 'Großhandel Donau', notes: 'Testdaten' })
    await startCatalogImport(
      ctx,
      { supplierId: donau.id, fileName: 'Artikelstamm-per-17.11.2026.zip', data: zipSync({ 'Datanorm.001': cp850(DONAU_FULL), 'datanorm.wrg': cp850(DONAU_GROUPS) }) },
      { wait: true },
    )
    await setDiscountGroups(ctx, donau.id, {
      groups: [
        { discountGroup: 'R10', percent: 30, label: 'Armaturen' },
        { discountGroup: 'R20', percent: 25, label: 'Heizung' },
        { discountGroup: 'R30', percent: 32, label: 'Speicher' },
      ],
    })
    const holter = await createSupplier(ctx, { name: 'Holter', notes: 'Testdaten' })
    await startCatalogImport(ctx, { supplierId: holter.id, fileName: 'holter.001', data: cp850(HOLTER_FULL) }, { wait: true })
    await setDiscountGroups(ctx, holter.id, { groups: [{ discountGroup: 'K1', percent: 40 }] })

    console.log(`Testdaten angelegt: 6 Kunden, 8 Belege${pdfAvailable ? ' (Rechnungen ausgestellt)' : ' (PDF-Dienst nicht erreichbar: Rechnungen mit manueller Nummer, nicht ausgestellt)'}, 2 Lieferanten.`)
  }

  console.log('')
  console.log('Anmeldung (NUR lokale Entwicklung):')
  console.log(`  E-Mail:   ${DEV_EMAIL}`)
  console.log(`  Passwort: ${DEV_PASSWORD}`)
  console.log(`  Datenbank: ${env.DATABASE_URL}${env.DATABASE_URL === DEV_LOCAL_DEFAULTS.DATABASE_URL ? ' (Standard von dev:local)' : ''}`)
} finally {
  await close()
}
