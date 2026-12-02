# Modernisierung – Stand und Plan

## 1. Ausgangslage (v1.0.19, Okt. 2021)

- Lerna/Yarn-1-Monorepo mit `web` (React 16, Webpack 4, Babel) und `native` (Electron 11).
- Daten: RxDB 9 + PouchDB in IndexedDB, nur lokal.
- Routing: React Router 5 + `connected-react-router` + **eigener Fork** von `history` (GitHub-Tarball).
- PDF: pdfmake 0.1 + pdfkit zum Vorab-Messen von Texthöhen, manuelle Seitenumbruch-Logik (~1000 Zeilen).
- Electron-spezifisch: `remote`-Modul (seit Electron 14 entfernt), eingebetteter pdf.js-Viewer (6 MB).
- Abhängigkeiten u. a. `faker` (2022 sabotiert/aufgegeben), `react-beautiful-dnd` (archiviert), `moment` (Wartungsmodus).

## 2. Erledigt in Schritt 1 (Branch `modernize-2026`)

| Bereich     | Vorher                                                 | Jetzt                                                                      |
| ----------- | ------------------------------------------------------ | -------------------------------------------------------------------------- |
| Struktur    | Lerna-Monorepo, 2 Pakete                               | Ein Paket, pnpm                                                            |
| Build       | Webpack 4 + Babel + 30 Loader/Plugins                  | Vite 8 (Rolldown)                                                          |
| React       | 16 + react-hot-loader                                  | 19 (`createRoot`, StrictMode)                                              |
| Routing     | Router 5 + connected-react-router + history-Fork       | React Router 8 (Data Router), `useBlocker` für „ungespeicherte Änderungen“ |
| State       | RTK 1, redux-logger                                    | RTK 2, react-redux 9, redux-saga 1.6                                       |
| UI          | Fluent UI 7, Font Awesome 5                            | Fluent UI 8, Font Awesome 7                                                |
| Datenbank   | RxDB 9 + PouchDB + async-lock                          | Dexie 4 (eine Tabelle, ~200 Zeilen Repository)                             |
| Import      | nur RxDB-Dump                                          | neues Format **und** alter RxDB-Dump (inkl. Schema v0 ohne MwSt.-Feld)     |
| Datum       | moment                                                 | dayjs                                                                      |
| Drag & Drop | react-beautiful-dnd                                    | @hello-pangea/dnd (API-kompatibler Fork)                                   |
| PDF         | pdfmake 0.1, Fonts per Gulp in `vfs_fonts.js` gebacken | pdfmake 0.3, Fonts lazy per URL; PDF-Modul wird erst beim Drucken geladen  |
| Testdaten   | faker (kompromittiert)                                 | @faker-js/faker, nur im Dev-Modus                                          |
| Firmendaten | GitHub-Secrets → Webpack-Env                           | `.env.local` (`VITE_COMPANY_*`)                                            |
| Electron    | Electron 11 + electron-builder                         | entfernt (siehe Desktop-Optionen unten)                                    |
| Qualität    | ESLint 7/Airbnb, Stylelint, keine Tests                | ESLint 10 (flat), Prettier 3, 14 Vitest-Tests, CI-Workflow                 |

Nebenbei behobene Fehler: Suchfelder setzten sich bei jedem Re-Render zurück; Regex-Sonderzeichen in der Suche konnten
Abfragen abbrechen; Dokument wurde vor dem Laden als „bereit“ markiert; Label „RechnungsNr.:“ brach im PDF um.

Bundle: Hauptchunk ~1,3 MB (davon ein Großteil Fluent UI), PDF-Teil (~1,9 MB) wird erst beim ersten Druck geladen.

## 3. Was noch „Legacy“ ist

- **Fluent UI 8** (Microsofts Fokus liegt auf v9) – schwer, Office-Look. → wird mit dem UI-Redesign ersetzt.
- **redux-saga + normalisierte Redux-Slices** – für eine CRUD-App mit Server überdimensioniert.
  → mit Backend durch TanStack Query (Server-State) + lokalen Formular-State ersetzen.
- **Klassenkomponenten** (SearchForm, ContextMenu) und viele `connect()`-HOCs.
- **JavaScript statt TypeScript** – für API/MCP/Frontend mit gemeinsamen Typen ist TS Pflicht.
- **PDF-Layout mit manuellem Höhenmessen** (`src/pdf/index.js`) – funktioniert, ist aber fragil.
- **Beträge als Float** – für Rechnungen sollten Cent-Integer (oder Decimal) verwendet werden.
- Fortlaufende Rechnungsnummern werden nicht vergeben/geprüft (in AT/DE rechtlich relevant).

## 4. Alternativen & Empfehlungen

### Desktop: Tauri vs. Electron vs. PWA

|                                 | Electron             | Tauri 2                                         | PWA                 |
| ------------------------------- | -------------------- | ----------------------------------------------- | ------------------- |
| Engine                          | gebündeltes Chromium | System-WebView (WebKit/macOS, WebView2/Windows) | Browser des Nutzers |
| Installer-Größe                 | ~100 MB+             | ~5–15 MB                                        | keiner              |
| Backend-Sprache                 | Node                 | Rust (+ JS-Plugins)                             | –                   |
| Auto-Update, Dateisystem, Druck | ja                   | ja (Plugins)                                    | eingeschränkt       |
| Aufwand für diese App           | mittel               | gering–mittel                                   | gering              |

**Entscheidung (01.12.2026): Tauri 2** als Desktop-Hülle um dieselbe Web-App. Electron wird nicht weitergeführt.
Die Web-App bleibt die Hauptplattform.

### PDF: pdfmake vs. Typst

Prototyp: [`prototypes/typst`](../prototypes/typst). Ergebnis:

- Typst erledigt Tabellenkopf-Wiederholung, unteilbare Positionen und „Gruppe bleibt bei erster Position“ selbst –
  das ersetzt die gesamte manuelle Mess-/Umbruchlogik. Das Template (~200 Zeilen) ist lesbar und auch für Agents/LLMs
  gut editierbar.
- Gleiche Eingabe (JSON im App-Format) → gleiches Layout im Browser, am Server oder per CLI.
- Ausführung: im Browser über `typst.ts` (WASM, ~28 MB unkomprimiert, lazy laden) oder serverseitig mit dem
  Typst-CLI/Rust-Crate. Für **Cloudflare Workers** ist das WASM voraussichtlich zu groß (Worker-Größenlimit) →
  dort eher Cloudflare Containers oder ein kleiner separater Render-Service. Muss gemessen werden.
- E-Rechnung: Typst kann PDF/A erzeugen; ZUGFeRD/XRechnung-XML müsste separat erzeugt und eingebettet werden.

**Plan:** Typst wird die PDF-Engine, mit einem Template für alle Laufzeiten:

- **Web:** `typst.ts` (WASM) in einem Web Worker, lazy geladen und vom Browser gecacht – die ~28 MB werden einmalig
  im Hintergrund geladen, die UI blockiert nicht.
- **Tauri:** Typst direkt als Rust-Crate im Tauri-Backend (kein WASM, schneller, offline).
- **API/MCP:** serverseitig (CLI/Crate), sobald das Backend steht.
  Bis zur Umstellung bleibt pdfmake 0.3 (funktioniert, getestet).

### Entscheidungen Stack (01.12.2026)

| Bereich         | Entscheidung                                                                        | Begründung                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Frontend        | **React 19 + Vite als SPA**, TypeScript                                             | Läuft unverändert im Browser und in Tauri (Next.js-Serverfunktionen laufen in Tauri nicht; eigene API existiert ohnehin) |
| Routing / Daten | **TanStack Router + TanStack Query**                                                | Typsicheres Routing, Server-State mit Cache statt Redux/Sagas                                                            |
| UI              | **shadcn/ui + Tailwind 4**, **Office-Look** (dicht, Ribbon/Toolbar), TanStack Table | Volle Kontrolle über Look & Verhalten, keine Pointer-Cursor                                                              |
| Drag & Drop     | **dnd-kit**                                                                         | Etablierter Standard, passt zu shadcn, verschachtelte Listen (Positionen + Alternativen)                                 |
| Desktop         | **Tauri 2**                                                                         | Schlank, System-WebView, Typst nativ in Rust                                                                             |
| PDF             | **Typst**                                                                           | Ein Template für Web (WASM im Worker), Tauri (Rust) und Server                                                           |
| Login           | **Better Auth**                                                                     | Sessions, Passkeys, Organisationen, OAuth/API-Keys für MCP                                                               |
| API             | **Hono** (Node/Bun), zod-Schemas → OpenAPI + MCP-Tools                              | Eine Service-Schicht für UI, API und MCP                                                                                 |
| Datenbank       | **PostgreSQL** + **Drizzle ORM**                                                    | Eigene Daten, Volltextsuche für Kataloge, pgvector für Vorschläge                                                        |
| Betrieb         | **Docker Compose** auf eigenem Server (statt Cloudflare D1/Workers)                 | Volle Kontrolle, Typst ohne Größenlimits                                                                                 |

### Datenbank

- Lokal (jetzt): Dexie. Übergangslösung; die Repository-Schicht (`src/database/documents.js`) ist die einzige Stelle,
  die beim Umstieg auf die API getauscht wird. Später optional als Offline-Zwischenspeicher mit Sync über die API.
- Server: **PostgreSQL + Drizzle** – Tabellen für Kunden, Dokumente, Positionen, Artikel/Kataloge. Datanorm-Suche über
  Volltext/`pg_trgm`, „ähnliche alte Rechnungen“ über `pgvector`. Backups per `pg_dump` (z. B. täglich, extern abgelegt).

### UI-Bibliothek (Ersatz für Fluent UI 8)

|                                            | Stärken                                                                                                                   | Schwächen                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **shadcn/ui** (Radix/Base UI + Tailwind 4) | Komponenten liegen als Code im Repo → volle Kontrolle über Look & Verhalten; sehr verbreitet; gut mit TanStack Table/Form | Komplexe Komponenten (Datagrid, Datepicker) selbst zusammenbauen |
| **Mantine 8**                              | Sehr vollständig (Dates, Forms, Notifications, Spotlight), schnell produktiv                                              | Eigener Look, weniger Kontrolle                                  |
| **Fluent UI v9**                           | Nachfolger von v8, Office-Look                                                                                            | Groß, Office-Optik, Microsoft-Ökosystem                          |

**Entscheidung:** shadcn/ui + Tailwind 4 + TanStack Table, gestaltet im Office-Look.

UI-Regel: **keine Pointer-(Hand-)Cursor** in der gesamten App (aktuell global in `src/global.scss` erzwungen; im
neuen UI von Anfang an so umsetzen).

## 5. Zielarchitektur

```
  Browser (SPA)  ─┐                                   ┌─ Agents / Claude ── MCP
  Tauri-App      ─┼── HTTPS ──► Caddy (Reverse Proxy) ┤
                  │                                   │
                  ▼                                   ▼
        ┌──────────────────── Docker Compose ─────────────────────┐
        │  web      statische SPA (React, Vite, shadcn)             │
        │  api      Hono (Node/Bun): REST + MCP-Server,             │
        │           Better Auth, gemeinsame Service-Schicht (zod)   │
        │  pdf      Typst-Renderer (CLI/Rust)                       │
        │  db       PostgreSQL (+ pg_trgm, pgvector)                │
        │  worker   Hintergrundjobs (Datanorm-Import, Embeddings)   │
        │  backup   pg_dump nach extern                             │
        └───────────────────────────────────────────────────────────┘
```

Grundsatz: **Jede Funktion existiert genau einmal als Service** (z. B. `createInvoice`, `searchArticles`,
`renderPdf`) und wird von REST-API, MCP-Tools und UI gleichermaßen genutzt. Schemas mit zod → daraus
OpenAPI und MCP-Tool-Definitionen ableiten.

## 6. Roadmap

1. **Schritt 1 – Aktualisieren & aufräumen** ✅ (dieser Branch)
2. **Schritt 2 – Monorepo & Backend-Grundgerüst**: pnpm-Workspace (`apps/web`, `apps/api`, `packages/shared`),
   TypeScript, Docker Compose (PostgreSQL, API), Drizzle-Schema, Better Auth, Dokument-API, Import des JSON-Exports,
   fortlaufende Nummernkreise, Typst-PDF serverseitig. Datenmodell inkl. **Rabatten**: Rabatt auf den ganzen Beleg
   (vor USt.) und individueller Rabatt je Position; Gruppen-, Netto- und Gesamtsummen berücksichtigen beide.
3. **Schritt 3 – Neues UI**: shadcn/ui nach „Variante 4 · Übersichtlich“ aus dem UI-Design-Canvas, TanStack Router/Query
   statt Redux/Sagas, dnd-kit, Typst-Vorschau (Web Worker), Tauri-2-Hülle, Rabatte im Editor.
4. **Schritt 4 – Kundenstamm**: Kunden als eigene Entität (statt Freitext im Dokument), Dubletten-Zusammenführung aus
   Altdaten.
5. **Schritt 5 – MCP-Server**: Tools für Kunden, Dokumente, Artikelsuche, PDF.
6. **Schritt 6 – Kataloge**: Datanorm 4/5-Import (Hintergrundjob im worker-Container), Lieferanten-APIs/IDS-Connect wo verfügbar,
   Preissuche im Editor.
7. **Schritt 7 – Vorschläge**: Positionen/Preise aus ähnlichen alten Dokumenten vorschlagen (Embeddings + Agent).
