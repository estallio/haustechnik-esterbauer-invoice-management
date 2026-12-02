# @hte/app

Neue Web-Oberfläche nach „Variante 4 · Übersichtlich“ (`docs/design/ui-variante-4`): React 19, Vite 8, TypeScript,
Tailwind CSS 4, shadcn/ui (Radix), TanStack Router + Query, zustand, lucide. Ersetzt später `apps/web`.

Stand **Phase 1**: Anmeldung, App-Rahmen mit Tabs und Kontextbereich, Belegliste, Beleg (nur lesen), Kunden mit
Standorten und Dateien, Artikelsuche, Einstellungen. Der Editor kommt in Phase 2.

## Starten (ohne Docker)

```bash
pnpm install
pnpm --filter @hte/api seed:dev   # einmalig: Testdaten in apps/api/data/pglite (API dabei NICHT laufen lassen)
pnpm dev:local                    # API auf http://localhost:3300 (PGlite-Datenbank, Migrationen beim Start)
pnpm dev:app                      # Oberfläche auf http://localhost:5173 (Proxy /api, /mcp → API)
```

Anmeldung mit den Testdaten (**nur lokale Entwicklung**, öffentlich bekannte Werte): `dev@example.at` /
`dev-passwort-123` – oder eigene Werte über `HTE_DEV_EMAIL` / `HTE_DEV_PASSWORD` beim `seed:dev`.

- **Dev-Datenbank:** `pnpm --filter @hte/api dev:local` setzt `DATABASE_URL=pglite:./data/pglite` (eingebettetes
  PostgreSQL im Prozess, gleiche Migrationen wie PostgreSQL inkl. `pg_trgm`), Port 3300, ein festes Entwicklungs-Secret
  und `WEB_ORIGIN`/`BETTER_AUTH_URL=http://localhost:5173`. Alles überschreibbar per Umgebung oder `apps/api/.env.local`.
  Mit `NODE_ENV=production` lehnt die API `pglite:` ab.
- **Nur ein Prozess je PGlite-Verzeichnis:** vor `seed:dev` die API stoppen. Neu beginnen: API stoppen,
  `apps/api/data/pglite` und `apps/api/data/files` löschen, `seed:dev` erneut ausführen. `seed:dev` legt Daten nur an,
  wenn es noch keine Kunden gibt (der Benutzer wird immer angelegt, falls er fehlt).
- **Testdaten:** Firmendaten aus `apps/pdf/templates/company.example.json`, 6 Kunden mit Standorten, Angebote und
  Rechnungen aus `sample-v2.json` / `sample-v2-firmenkunde.json` und ein paar kleinere (offen, überfällig, bezahlt,
  Angebot → Rechnung), eine Kundendatei, zwei Lieferanten mit einem kleinen synthetischen Datanorm-Auszug.
- **PDF-Vorschau / Ausstellen:** braucht den PDF-Dienst mit Typst-CLI: `PORT=3301 pnpm --filter @hte/pdf dev`
  (`dev:local` erwartet ihn auf 3301). Läuft er beim `seed:dev`, werden die Testrechnungen echt ausgestellt
  (fixierte PDFs), sonst bekommen sie eine manuelle Nummer.
- **Andere Ports:** `HTE_API_URL` (Proxy-Ziel, Standard `http://localhost:3300`) und `HTE_APP_PORT` (Standard 5173) für
  Vite; bei einem anderen App-Port auch `WEB_ORIGIN`/`BETTER_AUTH_URL` der API anpassen.

## Tests

```bash
pnpm --filter @hte/app test        # Vitest + Testing Library (Workspace-Store, Ziele, Status, Tabs, Login)
pnpm --filter @hte/app typecheck
pnpm --filter @hte/app test:e2e    # Playwright-Rauchtest; startet eigene Server (API :3310 mit data/e2e-pglite, App :5180)
```

Für `test:e2e` muss Chromium für Playwright installiert sein (`pnpm --filter @hte/app exec playwright install chromium`).

## Aufbau

| Pfad | Inhalt |
| --- | --- |
| `src/api/client.ts` | `fetch`-Wrapper (Cookie, JSON, `ApiError` mit `{ error, message, issues?, checks? }`, 401 → Login) |
| `src/api/queries.ts` | Query-Keys (`qk`) und Hooks je Ressource; Typen kommen aus den zod-Schemas der API (`@hte/api/schemas`, nur Typen) |
| `src/workspace/targets.ts` | `AppTarget` (zod): typisierte Ziele `documents`, `document`, `customers`, `customer`, `catalog`, `settings` ↔ URL |
| `src/workspace/store.ts` | Workspace-Store (zustand, in `localStorage`): Tabs, aktiver Tab, Split, Rückgängig; Fassade `workspace` für den Assistenten |
| `src/shell/` | Kopfzeile, Tabs, Navigation, Arbeitsbereich (Split), Kontextbereich, Befehlspalette (Strg/⌘ K), URL-Sync |
| `src/features/` | Belege, Kunden, Artikel, Einstellungen, Login |
| `src/components/ui/` | shadcn/ui-Komponenten, an das Design angepasst |

**Tabs und Navigation.** Listen (Belege, Kunden, Artikel, Einstellungen) liegen im festen ersten Tab; Belege und Kunden
öffnen eigene Tabs (derselbe Beleg nie doppelt, höchstens 12 Tabs). Die URL zeigt den aktiven Tab (Deep-Links,
Zurück). Für den Assistenten (später) und zum Ausprobieren in der Entwicklung (`window.__workspace` in der Konsole):

```ts
import { workspace } from '@/workspace/store'

workspace.openTab({ page: 'customer', id, tab: 'sites' })            // openedBy: 'assistant'
workspace.openTabs([{ page: 'document', id: a }, { page: 'document', id: b }], 'split')  // Hinweis + Rückgängig
workspace.navigate({ page: 'documents', filter: { view: 'open-invoices', q: 'huber' } })
workspace.focusTab(tabId); workspace.closeTabs(ids)                    // schließt nur saubere Assistenten-Tabs
workspace.activeView()                                                 // aktiver Tab, offene Tabs, Layout
```

**Regeln.** Keine Pointer-/Hand-Cursor (globale Regel in `src/styles.css`, gewinnt gegen jede `cursor-pointer`-Klasse;
Textfelder behalten den Text-Cursor). Geldbeträge, Summen, Daten, Einheiten und Positionsnummern kommen aus
`@hte/shared` – die App rechnet nichts selbst (Ausnahme: Summe der markierten Belege = Addition von Cent-Beträgen).
