// Compact tool activity in the chat („Suche Belege …“ → „Belege durchsucht“).
import { isUiTool } from './uiTools'

const LABELS: Record<string, [running: string, done: string]> = {
  search_documents: ['Suche Belege …', 'Belege durchsucht'],
  get_document: ['Lade Beleg …', 'Beleg geladen'],
  customer_overview: ['Lade Kundenübersicht …', 'Kundenübersicht geladen'],
  find_number_gaps: ['Prüfe Nummernfolge …', 'Nummernfolge geprüft'],
  search_items: ['Suche Positionen …', 'Positionen durchsucht'],
  search_articles: ['Suche Artikel …', 'Artikel durchsucht'],
  get_article: ['Lade Artikel …', 'Artikel geladen'],
  search_customers: ['Suche Kunden …', 'Kunden durchsucht'],
  get_customer: ['Lade Kunde …', 'Kunde geladen'],
  calculate_totals: ['Berechne Summen …', 'Summen berechnet'],
  check_document: ['Prüfe Beleg …', 'Beleg geprüft'],
  list_suppliers: ['Lade Lieferanten …', 'Lieferanten geladen'],
  compare_prices: ['Vergleiche Preise …', 'Preise verglichen'],
  navigate: ['Öffne Seite …', 'Seite geöffnet'],
  open_tabs: ['Öffne Tabs …', 'Tabs geöffnet'],
  focus_tab: ['Wechsle Tab …', 'Tab gewechselt'],
  highlight: ['Zeige Position …', 'Position gezeigt'],
  set_list_view: ['Setze Filter …', 'Liste gefiltert'],
  close_tabs: ['Schließe Tabs …', 'Tabs geschlossen'],
  open_preview: ['Speichere für die Vorschau …', 'PDF-Vorschau öffnen'],
  set_editor_view: ['Passe Ansicht an …', 'Ansicht angepasst'],
  article_to_position: ['Berechne Preisvorschlag …', 'Preisvorschlag berechnet'],
  list_customer_sites: ['Lade Standorte …', 'Standorte geladen'],
  list_files: ['Lade Dateien …', 'Dateien geladen'],
  get_company_settings: ['Lade Firmendaten …', 'Firmendaten geladen'],
  get_number_ranges: ['Lade Nummernkreise …', 'Nummernkreise geladen'],
}

export type ToolState = 'running' | 'done' | 'failed'

export function toolLabel(name: string, state: ToolState, input?: unknown, output?: unknown): string {
  if (state === 'failed') return `${LABELS[name]?.[1] ?? 'Werkzeug'} – fehlgeschlagen`
  if (name === 'open_tabs' && state === 'done') {
    const count = (input as { targets?: unknown[] } | undefined)?.targets?.length
    const split = (input as { layout?: string } | undefined)?.layout === 'split'
    if (count) return `${count === 1 ? '1 Tab' : `${count} Tabs`} ${split ? 'nebeneinander ' : ''}geöffnet`
  }
  if (name === 'close_tabs' && state === 'done') {
    const count = (output as { closed?: unknown[] } | undefined)?.closed?.length
    if (count) return count === 1 ? '1 Tab geschlossen' : `${count} Tabs geschlossen`
  }
  const [running, done] = LABELS[name] ?? ['Arbeite …', 'Erledigt']
  return state === 'running' ? running : done
}

export const isViewTool = isUiTool
