# Haustechnik Esterbauer – Angebote & Rechnungen

Web-App zum Erstellen und Verwalten von Angeboten und Rechnungen
(Positionen, Gruppen, Alternativpositionen, PDF-Erzeugung, JSON-Export/-Import).

![Screenshot](img/Screenshot.png)

## Stack (Stand 2026)

React 19 · Vite 8 · React Router 8 · Redux Toolkit 2 + redux-saga ·
Fluent UI 8 · Dexie 4 (IndexedDB) · pdfmake 0.3 · Vitest 5

Die Daten liegen lokal im Browser (IndexedDB). Ein Server/Backend folgt –
siehe [docs/MODERNISIERUNG.md](docs/MODERNISIERUNG.md) und [docs/ANFORDERUNGEN.md](docs/ANFORDERUNGEN.md).

## Entwicklung

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local   # Firmendaten für den PDF-Fuß
pnpm dev                     # http://localhost:5173
```

Testdaten im Dev-Modus: in der Browser-Konsole `seedTestData(30)` aufrufen.

| Befehl        | Zweck                                   |
| ------------- | --------------------------------------- |
| `pnpm dev`    | Dev-Server mit HMR                      |
| `pnpm build`  | Produktions-Build nach `dist/`          |
| `pnpm test`   | Unit-Tests (DB, Alt-Import, PDF-Render) |
| `pnpm lint`   | ESLint                                  |
| `pnpm format` | Prettier                                |

`SAMPLE_PDF_DIR=/pfad pnpm test` schreibt zusätzlich ein Beispiel-PDF zur
visuellen Kontrolle.

## Daten aus der alten Desktop-App (v1.x, Electron) übernehmen

1. In der alten App **Exportieren** → JSON-Datei speichern.
2. In der neuen App **Importieren** → Datei wählen.

Der Import erkennt das alte RxDB-Exportformat und das neue Format.
**Achtung:** Der Import ersetzt alle lokal vorhandenen Dokumente.

## Struktur (pnpm-Monorepo)

```
apps/web/          Web-App (React 19, Vite) – aktueller Stand, wird auf das neue UI umgebaut
apps/api/          REST-API + MCP-Server (Hono, Better Auth, PostgreSQL/Drizzle) – im Aufbau
packages/shared/   Domänenmodell, Berechnungen, Nummernlogik (TypeScript, zod) – im Aufbau
apps/pdf/          PDF-Dienst (Typst): templates/invoice-v2.typ = neues Rechnungslayout, render.sh
prototypes/typst/  Typst-Referenz des alten pdfmake-Layouts
docs/              Plan, Entscheidungen, Anforderungen
```
