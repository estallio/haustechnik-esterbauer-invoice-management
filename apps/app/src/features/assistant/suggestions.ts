// Suggestion chips per view (the pills of the design boards).
import type { AppPage } from '@hte/shared'

const BY_PAGE: Record<AppPage, string[]> = {
  documents: ['Welche Rechnungsnummern fehlen heuer?', 'Zeig mir die offenen Rechnungen', 'Welche Angebote sind noch offen?'],
  document: ['Fasse diesen Beleg zusammen', 'Gibt es Prüfungen oder Warnungen?', 'Ähnliche Angebote suchen'],
  customers: ['Wie steht’s bei Kunde Berger?', 'Öffne Berger und Huber nebeneinander'],
  customer: ['Welche Baustellen hat der Kunde?', 'Welche Rechnungen sind noch offen?'],
  catalog: ['Material für 2 Heizkörper 600 × 1000 suchen', 'Welche Lieferanten gibt es?'],
  settings: ['Welche Rechnungsnummern fehlen heuer?'],
}

export const suggestionsFor = (page: AppPage): string[] => BY_PAGE[page]
