// The in-app assistant's actions (docs/AGENT-KONZEPT.md § 5): every change the UI can make, as typed client tools
// (tool calls without server `execute`). The browser performs them as the signed-in user through the app's normal API
// client / editor store, shows the change where it happens (highlighted) and offers „Rückgängig“. Only actions with
// `requiresConfirmation` (issuing, deleting what existed before the conversation) wait for an approval card first.
// One registry for both sides: the agent server builds its tool definitions from it, the app's executor implements
// every entry (a test checks both), and `UI_CAPABILITIES` maps every user action of the UI to the tools covering it.
//
// The schemas here are what the model sees (JSON schema): plain types, no transforms. The executor validates the
// result again with the domain schemas (quantities, prices, items) before anything is shown or saved.
// Money in action inputs is in **euros** (spoken „49,90 Euro“ → 49.9); the app converts to cents and computes
// every amount itself (the model never calculates money).
import { z } from 'zod'
import { DocumentTypeSchema, ServicePeriodSchema, UnitSchema } from './schemas.ts'
import { UI_TOOL_NAMES } from './targets.ts'

const IdField = (what: string) => z.string().min(1).max(100).describe(`ID ${what}`)
const DocumentIdField = IdField('des Belegs')
const CustomerIdField = IdField('des Kunden')

/** Reference to a line of a document: its ID or its position number as shown in the editor. */
export const ItemRefSchema = z
  .string()
  .min(1)
  .max(100)
  .describe('ID oder Positionsnummer wie in der Ansicht („2.3“, Gruppe „2“, Alternative „2.3A“)')

const Euro = z.number().min(-10_000_000).max(10_000_000)

const QuantityField = z.number().min(-1_000_000).max(1_000_000).describe('Menge (Standard 1)')
const UnitField = UnitSchema.describe(
  'Einheit: PIECES = Stück, HOURS = Stunden, METERS = Meter, LITRES = Liter, FLAT_RATE = Pauschal, SET = Set, UNIT = Einheit, TOTAL = Gesamt',
)
const PercentField = z.number().min(-999.99).max(999.99)

/** One position or alternative as the model describes it. */
export const ActionLineSchema = z.object({
  title: z.string().trim().min(1).max(300).describe('Bezeichnung, kurz wie auf dem Beleg'),
  text: z.string().max(4000).optional().describe('Zusatztext (mehrzeilig, optional)'),
  quantity: QuantityField.optional(),
  unit: UnitField.optional().describe('Einheit (Standard PIECES = Stück)'),
  unitPriceEuro: Euro.optional().describe(
    'Einzelpreis netto in EURO (49.9 = 49,90 €), nur vom Benutzer genannt; Katalogpreise über insert_article',
  ),
  discountPercent: PercentField.optional().describe('Rabatt auf diese Zeile in %'),
  purchasePriceEuro: Euro.optional().describe('Einkaufspreis je Einheit in EURO (intern, nie gedruckt)'),
  markupPercent: z.number().min(0).max(1000).optional().describe('Aufschlag auf den Einkauf in % (ohne unitPriceEuro rechnet die App den Preis)'),
  supplierName: z.string().max(200).optional().describe('Lieferant (intern)'),
  articleNo: z.string().max(100).optional().describe('Artikelnummer (intern)'),
})
export type ActionLine = z.infer<typeof ActionLineSchema>

export const ItemChangesSchema = ActionLineSchema.partial().extend({
  applySuggestedPrice: z
    .boolean()
    .optional()
    .describe('true: Verkaufspreis = Einkaufspreis + Aufschlag (die App rechnet, mit den neuen oder vorhandenen Werten)'),
})
export type ItemChanges = z.infer<typeof ItemChangesSchema>

const CustomerFields = {
  name: z.string().trim().min(1).max(300).describe('Name (Firma oder Vor- und Nachname; mehrzeilig möglich)'),
  address: z.string().max(1000).optional().describe('Anschrift, mehrzeilig: „Straße Nr\\nPLZ Ort“'),
  isBusiness: z.boolean().optional().describe('Firmenkunde (hat ggf. eine UID)'),
  uid: z.string().max(40).optional().describe('UID-Nummer (nur Firmen)'),
  email: z.string().max(200).optional(),
  phone: z.string().max(100).optional(),
  notes: z.string().max(4000).optional().describe('Notizen (intern)'),
}

const SiteFields = {
  name: z.string().trim().min(1).max(300).describe('Bezeichnung, z. B. „Baustelle Leonding“'),
  address: z.string().max(1000).optional().describe('Anschrift, mehrzeilig'),
  notes: z.string().max(4000).optional(),
}

const DocumentHeaderFields = {
  subject: z.string().max(500).optional().describe('Betreff (wird gedruckt)'),
  projectName: z.string().max(300).optional().describe('Interne Projektbezeichnung (nicht gedruckt)'),
  headline: z.string().max(300).optional().describe('Überschrift unter „Angebot“/„Rechnung“'),
  headerText: z.string().max(8000).optional().describe('Einleitungstext über den Positionen'),
  footerText: z.string().max(8000).optional().describe('Schlusstext unter der Summe'),
  date: z.iso.date().optional().describe('Belegdatum YYYY-MM-DD'),
  validUntil: z.iso.date().nullable().optional().describe('Nur Angebote: gültig bis YYYY-MM-DD'),
  servicePeriod: ServicePeriodSchema.nullable()
    .optional()
    .describe('Leistungsdatum/-zeitraum: { kind: "DATE", date } | { kind: "RANGE", from, to } | { kind: "TEXT", text }'),
}

const PricingSchema = z.object({
  mode: z
    .enum(['list', 'hiddenDiscount', 'visibleDiscount', 'markup', 'custom'])
    .describe('list = Listenpreis, hiddenDiscount = Liste minus percent % (unsichtbar), visibleDiscount = Liste mit Zeilenrabatt percent %, markup = Einkauf plus percent %, custom = eigener Preis'),
  percent: z.number().min(0).max(1000).optional(),
  unitPriceEuro: Euro.optional().describe('Nur bei custom: Einzelpreis in EURO'),
})

export interface AssistantActionDef {
  /** German description for the model. */
  description: string
  inputSchema: z.ZodObject
  /** Short German label of the card („Neuer Kunde“). */
  label: string
  /** Area (grouping in the parity overview). */
  area: 'customers' | 'sites' | 'documents' | 'items' | 'catalog'
  /** Changes an open document through the editor (preview in the editor, one undo step). */
  editor?: true
  /**
   * Irreversible or legally relevant (issue, delete): the browser shows an approval card and runs it only after
   * „Ausführen“. Deleting something created in the same conversation needs no card (it is the undo of that step).
   * Everything else runs directly and can be undone.
   */
  requiresConfirmation?: true
}

const def = <T extends AssistantActionDef>(d: T) => d

/** Every change the assistant can propose. Name → description, schema, metadata. */
export const ASSISTANT_ACTIONS = {
  // ---------- Customers and sites ----------
  create_customer: def({
    label: 'Neuer Kunde',
    area: 'customers',
    description:
      'Legt einen Kunden an (Kundennummer vergibt die App) und zeigt ihn. Frag vorher nach, was fehlt (mindestens Name; Anschrift fast immer); nie Angaben erfinden.',
    inputSchema: z.object(CustomerFields),
  }),
  update_customer: def({
    label: 'Kunde ändern',
    area: 'customers',
    description: 'Ändert Stammdaten eines Kunden (nur die geänderten Felder angeben).',
    inputSchema: z.object({ customerId: CustomerIdField, changes: z.object(CustomerFields).partial() }),
  }),
  delete_customer: def({
    label: 'Kunde löschen',
    area: 'customers',
    requiresConfirmation: true,
    description: 'Löscht einen Kunden endgültig (mit Standorten und Dateien; Belege behalten ihre Kundendaten). Nur auf ausdrücklichen Wunsch; der Benutzer bestätigt auf einer Karte.',
    inputSchema: z.object({ customerId: CustomerIdField }),
  }),
  create_site: def({
    label: 'Neuer Standort',
    area: 'sites',
    description: 'Legt einen Standort (Baustelle/Adresse) für einen Kunden an.',
    inputSchema: z.object({ customerId: CustomerIdField, ...SiteFields }),
  }),
  update_site: def({
    label: 'Standort ändern',
    area: 'sites',
    description: 'Ändert einen Standort (Bezeichnung, Anschrift, Notizen; nur geänderte Felder).',
    inputSchema: z.object({ customerId: CustomerIdField, siteId: IdField('des Standorts'), changes: z.object(SiteFields).partial() }),
  }),
  delete_site: def({
    label: 'Standort löschen',
    area: 'sites',
    requiresConfirmation: true,
    description: 'Löscht einen Standort endgültig. Nur auf ausdrücklichen Wunsch; der Benutzer bestätigt auf einer Karte.',
    inputSchema: z.object({ customerId: CustomerIdField, siteId: IdField('des Standorts') }),
  }),

  // ---------- Documents ----------
  create_document: def({
    label: 'Neuer Beleg',
    area: 'documents',
    description:
      'Legt einen Entwurf an (Angebot bekommt die Nummer sofort, Rechnung erst beim Ausstellen) und öffnet ihn in einem Tab. Kunde vorher klären (bestehend suchen oder neu anlegen); nie einen Kunden erfinden.',
    inputSchema: z.object({
      type: DocumentTypeSchema.describe('OFFER = Angebot, INVOICE = Rechnung'),
      customerId: CustomerIdField.optional(),
      siteId: IdField('des Standorts').optional(),
      ...DocumentHeaderFields,
    }),
  }),
  update_document: def({
    label: 'Beleg ändern',
    area: 'documents',
    editor: true,
    description:
      'Ändert den Belegkopf: Betreff, Projekt, Überschrift, Texte, Datum, Leistungszeitraum, USt.-Satz, Belegrabatt (discountPercent), Status, Kunde oder Standort. Nur geänderte Felder angeben. Läuft über den Editor (ein Rückgängig-Schritt).',
    inputSchema: z.object({
      documentId: DocumentIdField,
      changes: z
        .object({
          ...DocumentHeaderFields,
          vatRate: z.number().min(0).max(100).optional().describe('USt.-Satz in % (Standard 20)'),
          discountPercent: PercentField.optional().describe('Rabatt auf den ganzen Beleg in % (vor USt.)'),
          status: z
            .enum(['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'INVOICED', 'PAID', 'CANCELLED'])
            .optional()
            .describe('Status. Angebote: DRAFT, SENT, ACCEPTED, REJECTED, INVOICED. Rechnungen: DRAFT, SENT, PAID, CANCELLED. Ausstellen ist eine eigene Aktion.'),
          customerId: CustomerIdField.optional().describe('Anderer Kunde (ID aus search_customers)'),
          siteId: IdField('des Standorts').nullable().optional().describe('Standort des Kunden, null = keiner'),
        })
        .describe('Nur die Felder, die sich ändern'),
    }),
  }),
  duplicate_document: def({
    label: 'Beleg duplizieren',
    area: 'documents',
    description: 'Kopiert einen Beleg als neuen Entwurf und öffnet die Kopie.',
    inputSchema: z.object({ documentId: DocumentIdField }),
  }),
  convert_offer_to_invoice: def({
    label: 'Rechnung aus Angebot',
    area: 'documents',
    description:
      'Macht aus einem Angebot einen Rechnungsentwurf und öffnet ihn. Hat das Angebot Alternativen, vorher fragen, was beauftragt wurde, und selection angeben (leeres Array = überall die ursprüngliche Position).',
    inputSchema: z.object({
      offerId: IdField('des Angebots'),
      selection: z
        .array(z.object({ positionRef: ItemRefSchema, alternativeRef: ItemRefSchema }))
        .max(200)
        .optional()
        .describe('Gewählte Alternative je Position; Positionen ohne Eintrag bleiben wie im Angebot. Pflicht, wenn das Angebot Alternativen hat ([] = keine)'),
    }),
  }),
  delete_document: def({
    label: 'Beleg löschen',
    area: 'documents',
    requiresConfirmation: true,
    description: 'Löscht einen Beleg endgültig. Nur auf ausdrücklichen Wunsch; der Benutzer bestätigt auf einer Karte (außer der Beleg wurde in diesem Gespräch angelegt). Ausgestellte Rechnungen nur Administratoren.',
    inputSchema: z.object({ documentId: DocumentIdField }),
  }),
  issue_document: def({
    label: 'Rechnung ausstellen',
    area: 'documents',
    requiresConfirmation: true,
    description:
      'Stellt eine Rechnung aus (endgültiges PDF, Nummer, Status „Wartet auf Zahlung“) – nach Bestätigung auf einer Karte mit den Prüfungen; Fehler verhindern das Ausstellen. Nur auf ausdrücklichen Wunsch.',
    inputSchema: z.object({ documentId: DocumentIdField }),
  }),

  // ---------- Items of an open document (editor) ----------
  add_positions: def({
    label: 'Positionen hinzufügen',
    area: 'items',
    editor: true,
    description:
      'Fügt Positionen in einen Beleg ein (eine oder mehrere). Ohne afterRef/groupRef: hinter die markierte Zeile, sonst ans Ende.',
    inputSchema: z.object({
      documentId: DocumentIdField,
      positions: z.array(ActionLineSchema).min(1).max(50),
      afterRef: ItemRefSchema.optional().describe('Hinter dieser Position einfügen'),
      groupRef: ItemRefSchema.optional().describe('Am Ende dieser Gruppe einfügen'),
    }),
  }),
  update_item: def({
    label: 'Position ändern',
    area: 'items',
    editor: true,
    description:
      'Ändert eine Position, Alternative oder Gruppe (nur title): Menge, Einheit, Preis (EURO), Zeilenrabatt, Texte, Einkaufspreis/Aufschlag. Nur geänderte Felder angeben.',
    inputSchema: z.object({ documentId: DocumentIdField, ref: ItemRefSchema, changes: ItemChangesSchema }),
  }),
  remove_items: def({
    label: 'Positionen entfernen',
    area: 'items',
    editor: true,
    description: 'Entfernt Positionen, Alternativen oder Gruppen (samt Positionen) aus dem Beleg (Rückgängig im Editor).',
    inputSchema: z.object({ documentId: DocumentIdField, refs: z.array(ItemRefSchema).min(1).max(100) }),
  }),
  move_item: def({
    label: 'Position verschieben',
    area: 'items',
    editor: true,
    description: 'Verschiebt eine Position, Alternative oder Gruppe nach oben/unten (Positionen wandern über Gruppengrenzen).',
    inputSchema: z.object({
      documentId: DocumentIdField,
      ref: ItemRefSchema,
      direction: z.enum(['up', 'down']),
      steps: z.int().min(1).max(100).optional().describe('Wie viele Plätze (Standard 1)'),
    }),
  }),
  duplicate_item: def({
    label: 'Position duplizieren',
    area: 'items',
    editor: true,
    description: 'Kopiert eine Position (mit Alternativen), Alternative oder Gruppe (mit Positionen) direkt dahinter.',
    inputSchema: z.object({ documentId: DocumentIdField, ref: ItemRefSchema }),
  }),
  add_group: def({
    label: 'Gruppe hinzufügen',
    area: 'items',
    editor: true,
    description:
      'Fügt eine Gruppe ein (optional mit Positionen). Ein Beleg ohne Gruppen wird dabei zuerst in Gruppen umgewandelt („Allgemein“).',
    inputSchema: z.object({
      documentId: DocumentIdField,
      title: z.string().trim().min(1).max(300),
      afterRef: ItemRefSchema.optional().describe('Hinter der Gruppe dieses Elements (Standard: am Ende)'),
      positions: z.array(ActionLineSchema).max(50).optional(),
    }),
  }),
  add_alternative: def({
    label: 'Alternative hinzufügen',
    area: 'items',
    editor: true,
    description: 'Fügt eine Alternative zu einer Position ein (zählt nicht zur Summe). Menge/Einheit standardmäßig wie die Position.',
    inputSchema: z.object({ documentId: DocumentIdField, positionRef: ItemRefSchema, alternative: ActionLineSchema }),
  }),
  convert_to_groups: def({
    label: 'In Gruppen umwandeln',
    area: 'items',
    editor: true,
    description:
      'Gliedert einen Beleg ohne Gruppen in Gruppen. Ohne groups: eine Gruppe „Allgemein“ mit allen Positionen.',
    inputSchema: z.object({
      documentId: DocumentIdField,
      groups: z
        .array(z.object({ title: z.string().trim().min(1).max(300), refs: z.array(ItemRefSchema).min(1) }))
        .max(50)
        .optional(),
      defaultTitle: z.string().max(300).optional().describe('Gruppe für nicht zugeordnete Positionen (Standard „Allgemein“)'),
    }),
  }),
  copy_items: def({
    label: 'Aus anderem Beleg übernehmen',
    area: 'items',
    editor: true,
    description:
      'Übernimmt Gruppen/Positionen/Alternativen (IDs aus get_document oder search_items) und optional Einleitungs-/Schlusstext aus einem anderen Beleg. Ohne itemIds alles.',
    inputSchema: z.object({
      documentId: DocumentIdField.describe('Zielbeleg'),
      sourceDocumentId: IdField('des Quellbelegs'),
      itemIds: z.array(z.string().min(1)).max(200).optional(),
      includeAlternatives: z.boolean().optional(),
      copyTexts: z.object({ headerText: z.boolean().optional(), footerText: z.boolean().optional() }).optional(),
      afterRef: ItemRefSchema.optional(),
    }),
  }),

  // ---------- Catalog ----------
  insert_article: def({
    label: 'Artikel einfügen',
    area: 'catalog',
    editor: true,
    description:
      'Fügt einen Katalogartikel (supplierId + articleNo aus search_articles/compare_prices) als Position ein. Die App rechnet den Preis: Standard Einkauf + 45 % Aufschlag (sonst Listenpreis); pricing ändert das. quantity zählt in der Einheit des Artikels (catalogUnit): Bei „100 Stk“ sind 200 Stück quantity 2.',
    inputSchema: z.object({
      documentId: DocumentIdField,
      supplierId: z.string().min(1).max(100),
      articleNo: z.string().min(1).max(100),
      quantity: QuantityField.optional(),
      pricing: PricingSchema.optional(),
      afterRef: ItemRefSchema.optional(),
      alternativeOf: ItemRefSchema.optional().describe('Als Alternative zu dieser Position'),
      replaceRef: ItemRefSchema.optional().describe('Diese (leere) Zeile ersetzen'),
    }),
  }),
} as const satisfies Record<string, AssistantActionDef>

export type AssistantActionName = keyof typeof ASSISTANT_ACTIONS
export const ASSISTANT_ACTION_NAMES = Object.keys(ASSISTANT_ACTIONS) as AssistantActionName[]
export type AssistantActionInput<N extends AssistantActionName> = z.infer<(typeof ASSISTANT_ACTIONS)[N]['inputSchema']>
export const isAssistantAction = (name: string): name is AssistantActionName => Object.hasOwn(ASSISTANT_ACTIONS, name)

// ---------- Questions ----------

export const AskUserInputSchema = z.object({
  question: z.string().trim().min(1).max(500).describe('Kurze Frage auf Deutsch („Für welchen Kunden?“)'),
  choices: z
    .array(z.string().trim().min(1).max(120))
    .max(6)
    .optional()
    .describe('Antwortmöglichkeiten als Knöpfe (höchstens 6, z. B. gefundene Kunden und „Neuer Kunde“)'),
})
export type AskUserInput = z.infer<typeof AskUserInputSchema>

export const ASK_USER_TOOL = {
  description:
    'Stellt dem Benutzer eine Rückfrage (mit Knöpfen; er kann auch tippen oder sprechen) und wartet auf die Antwort. Nutze das, wenn Angaben fehlen oder unklar sind, statt zu raten. Eine Frage auf einmal.',
  inputSchema: AskUserInputSchema,
} as const

/** What the browser sends back for an action (the tool result the model sees). */
export type ActionOutcome =
  | { status: 'executed'; summary: string; [key: string]: unknown }
  /** Confirmation card cancelled. */
  | { status: 'rejected'; summary: string }
  /** The user typed/spoke something else while a confirmation card was open. */
  | { status: 'change_requested'; summary: string; userMessage: string }
  | { status: 'failed'; error: string }

/** Actions that wait for an approval card (unless they delete something created in this conversation). */
export const CONFIRMED_ACTIONS = (Object.keys(ASSISTANT_ACTIONS) as AssistantActionName[]).filter(
  (name) => (ASSISTANT_ACTIONS[name] as AssistantActionDef).requiresConfirmation === true,
)

export type AskUserOutcome = { answer: string; via: 'choice' | 'text' } | { status: 'cancelled' }

// ---------- Parity: user actions of the UI → tools ----------

/**
 * Every user action of the UI and the assistant tool(s) that cover it (read tools, view tools, actions). `excluded`
 * documents a deliberate gap. The app's parity test maps the UI's own commands and mutation hooks to these ids, the
 * agent's test checks that every named tool exists.
 */
export const UI_CAPABILITIES: Record<string, { label: string; tools?: readonly string[]; excluded?: string }> = {
  // Navigation and view
  'nav.open': { label: 'Seite, Beleg oder Kunde öffnen', tools: ['navigate', 'highlight'] },
  'nav.tabs': { label: 'Mehrere Tabs, nebeneinander', tools: ['open_tabs', 'focus_tab'] },
  'nav.closeTabs': { label: 'Tabs schließen', tools: ['close_tabs'] },
  'list.filter': { label: 'Listen filtern/suchen (Belege, Kunden, Katalog)', tools: ['set_list_view', 'navigate'] },
  'document.preview': { label: 'PDF-Vorschau öffnen', tools: ['open_preview'] },
  'editor.view': { label: 'Einkauf einblenden, Gruppen auf-/zuklappen', tools: ['set_editor_view'] },
  // Customers and sites
  'customer.create': { label: 'Kunde anlegen', tools: ['create_customer'] },
  'customer.update': { label: 'Kunde bearbeiten', tools: ['update_customer'] },
  'customer.delete': { label: 'Kunde löschen', tools: ['delete_customer'] },
  'customer.read': { label: 'Kunde, Übersicht, Standorte ansehen', tools: ['search_customers', 'get_customer', 'customer_overview', 'list_customer_sites'] },
  'site.create': { label: 'Standort anlegen', tools: ['create_site'] },
  'site.update': { label: 'Standort bearbeiten', tools: ['update_site'] },
  'site.delete': { label: 'Standort löschen', tools: ['delete_site'] },
  // Documents
  'document.read': { label: 'Belege suchen und ansehen, Prüfungen', tools: ['search_documents', 'get_document', 'check_document', 'calculate_totals'] },
  'document.create': { label: 'Angebot/Rechnung anlegen (mit Kunde/Standort)', tools: ['create_document'] },
  'document.header': { label: 'Kopf: Betreff, Projekt, Texte, Datum, Leistungszeitraum, USt.', tools: ['update_document'] },
  'document.customer': { label: 'Kunde/Standort des Belegs wechseln', tools: ['update_document'] },
  'document.status': { label: 'Status setzen', tools: ['update_document'] },
  'document.discount': { label: 'Rabatt auf den ganzen Beleg', tools: ['update_document'] },
  'document.duplicate': { label: 'Beleg duplizieren', tools: ['duplicate_document'] },
  'document.convert': { label: 'Angebot → Rechnung (Alternativen wählen)', tools: ['convert_offer_to_invoice'] },
  'document.delete': { label: 'Beleg löschen', tools: ['delete_document'] },
  'document.issue': { label: 'Rechnung ausstellen', tools: ['issue_document'] },
  'document.save': { label: 'Speichern, Rückgängig/Wiederholen', excluded: 'Autosave und Rückgängig laufen im Editor; jede Aktion des Assistenten ist ein Rückgängig-Schritt (Strg Z oder „Rückgängig“ im Chat).' },
  'document.renumber': { label: 'Nummer ändern (Umnummerieren)', excluded: 'Nummern vergibt das System; Umnummerieren (bestätigungspflichtig, Admin, Protokoll) bleibt bewusst beim Menschen.' },
  'numbers.gaps': { label: 'Nummernlücken finden', tools: ['find_number_gaps'] },
  // Items
  'item.addPosition': { label: 'Position hinzufügen', tools: ['add_positions'] },
  'item.addGroup': { label: 'Gruppe hinzufügen', tools: ['add_group'] },
  'item.addAlternative': { label: 'Alternative hinzufügen', tools: ['add_alternative'] },
  'item.update': { label: 'Position/Alternative/Gruppe bearbeiten (Menge, Preis, Texte)', tools: ['update_item'] },
  'item.lineDiscount': { label: 'Rabatt auf eine Position', tools: ['update_item'] },
  'item.purchase': { label: 'Einkaufspreis, Aufschlag, vorgeschlagener Preis', tools: ['update_item', 'article_to_position'] },
  'item.remove': { label: 'Position/Gruppe/Alternative löschen', tools: ['remove_items'] },
  'item.move': { label: 'Verschieben (Pfeile, Ziehen)', tools: ['move_item'] },
  'item.duplicate': { label: 'Element duplizieren', tools: ['duplicate_item'] },
  'item.toGroups': { label: 'In Gruppen umwandeln', tools: ['convert_to_groups'] },
  'item.copyFrom': { label: 'Positionen/Texte aus eigenen Belegen übernehmen', tools: ['search_items', 'copy_items'] },
  // Catalog
  'catalog.search': { label: 'Artikel suchen, Preise vergleichen, Lieferanten', tools: ['search_articles', 'get_article', 'compare_prices', 'list_suppliers'] },
  'catalog.insert': { label: 'Artikel als Position einfügen', tools: ['insert_article'] },
  'document.send': {
    label: 'Angebot oder Rechnung per E-Mail senden',
    excluded: 'Nachrichten an Kunden prüft und verschickt immer ein Mensch.',
  },
  // Files
  'files.list': { label: 'Dateien ansehen', tools: ['list_files'] },
  'files.upload': { label: 'Datei hochladen', excluded: 'Braucht eine Datei vom Rechner des Benutzers (Ziehen/Auswählen); per Sprache nicht sinnvoll.' },
  'files.manage': { label: 'Datei umbenennen/löschen', excluded: 'Selten; bleibt in der Oberfläche.' },
  // Settings
  'settings.read': { label: 'Firmendaten, Nummernkreise ansehen', tools: ['get_company_settings', 'get_number_ranges'] },
  'settings.update': { label: 'Firmendaten, Nummernkreise, App-Einstellungen ändern', excluded: 'Administration bleibt beim Menschen (nur Admins, selten).' },
  'import.legacy': { label: 'Altdaten importieren', excluded: 'Einmalige Administration.' },
  'import.catalog': { label: 'Datanorm-Katalog und Rabattgruppen importieren', excluded: 'Braucht Dateien vom Rechner des Benutzers; Administration bleibt beim Menschen.' },
  'supplier.account': {
    label: 'Portal-Zugang eines Lieferanten speichern',
    excluded: 'Zugangsdaten und Passwörter gibt nur ein Administrator ein; Agents sehen sie nie.',
  },
  'supplier.fetch': {
    label: 'Automatischen Abruf eines Lieferanten einstellen oder starten',
    excluded: 'Administration der Lieferanten-Anbindung bleibt beim Menschen.',
  },
  'mail.account': {
    label: 'E-Mail-Konto der App einstellen, testen oder entfernen',
    excluded: 'Zugang und Passwort gibt nur ein Administrator ein; Agents sehen sie nie.',
  },
  'mailbox.settings': {
    label: 'Datanorm-Mails einstellen oder prüfen',
    excluded: 'Administration der Lieferanten-Anbindung bleibt beim Menschen.',
  },
}

/** All client tools (run in the browser): view tools, question, actions. */
export const CLIENT_TOOL_NAMES: readonly string[] = [...UI_TOOL_NAMES, 'ask_user', ...ASSISTANT_ACTION_NAMES]
