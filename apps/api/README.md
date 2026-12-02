# @hte/api

REST-API und MCP-Server für Angebote und Rechnungen (Hono, Better Auth, PostgreSQL/Drizzle). Alle Funktionen
liegen einmal in der Service-Schicht (`src/services`); REST-Routen (`src/routes`) und MCP-Tools (`src/mcp`) rufen
nur diese auf.

## Starten

```bash
docker compose up -d db                 # PostgreSQL (siehe docker-compose.yml im Repo-Root)
cp .env.example .env                    # im Repo-Root: DATABASE_URL, BETTER_AUTH_SECRET (>= 32 Zeichen), BETTER_AUTH_URL, PDF_SERVICE_URL
pnpm --filter @hte/api dev              # http://localhost:3000, wendet Migrationen beim Start an
pnpm --filter @hte/api test             # Vitest mit PGlite, keine Datenbank nötig
pnpm --filter @hte/api db:generate      # neue Migration nach Schema-Änderung (drizzle-kit)
```

Der PDF-Dienst (`apps/pdf`) muss für PDFs erreichbar sein (`PDF_SERVICE_URL`, Standard `http://localhost:3001`).
Ohne hinterlegte Firmendaten (`PUT /api/settings/company`) kann kein PDF erstellt werden.

## Regeln

- **Frei bearbeitbar + Prüfungen**: Speichern scheitert nur an strukturell ungültigen Eingaben, an einer Nummer, die
  ein anderer Beleg hat (409), oder an einer veralteten Version (409). Alles andere melden die Prüfungen
  (`runChecks` aus `@hte/shared`: `{ code, severity: info|warning|error, message, path? }`). Sie stehen in jeder
  Antwort zu Belegen (`checks`); Fehler (`error`) verhindern nur den Export.
- **Nummern**: Angebote bekommen ihre Nummer beim Anlegen, Rechnungen erst beim **Export** (je Belegart einstellbar:
  `assignOn: 'create' | 'export'` im Nummernkreis). Nummern bleiben manuell änderbar; eine gesetzte Nummer ist für
  ihren Beleg reserviert (`document_numbers`).
- **Export** (`POST …/export`, `src/services/export.ts`): in einer Transaktion Prüfungen (Fehler → 422
  `export_blocked` mit `checks`), nächste Nummer vergeben (falls keine), Status `DRAFT` → `SENT` („Beim Kunden“ /
  „Wartet auf Zahlung“; kein eigener Status), `exportedAt` (erster Export) setzen, PDF erzeugen. Schlägt das PDF
  fehl, wird alles zurückgerollt – keine Nummer verbraucht. `GET …/pdf` ist nur eine Vorschau und ändert nichts.
- **Teilrechnungen**: Ein Angebot kann beliebig oft umgewandelt werden; es bleibt nach der ersten Umwandlung
  `INVOICED`. Antworten zu Angeboten enthalten `invoicing` (Rechnungen aus dem Angebot, verrechneter Betrag ohne
  stornierte Rechnungen, Rest).
- **Löschen ist endgültig** (Belege und Kunden). Die Nummernreservierung verschwindet mit dem Beleg; wird eine
  Nummer frei, meldet die Antwort `NUMBER_FREED` („Rechnungsnummer 2027-018 wird frei – Lücke im Nummernkreis.“).
  Rechnungen eines gelöschten Angebots bleiben (Verweis → `null`), Belege eines gelöschten Kunden behalten ihre
  Kundendaten.
- **Kundennummern** kommen aus dem Nummernkreis `CUSTOMER` (Standard `K-{SEQ:4}`), sind änderbar und eindeutig (409).

## REST

OpenAPI: `GET /openapi.json`. Anmeldung über Better Auth (`/api/auth/*`), danach Session-Cookie oder Bearer-Token.

| Bereich       | Endpunkte                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------- |
| System        | `GET /health`, `GET /api/me`                                                                    |
| Belege        | `GET/POST /api/documents`, `GET/PATCH/DELETE /api/documents/{id}`, `POST …/duplicate`, `POST …/convert`, `POST …/export`, `GET …/checks`, `GET …/pdf` |
| Kunden        | `GET/POST /api/customers`, `GET/PATCH/DELETE /api/customers/{id}`                               |
| Einstellungen | `GET/PUT /api/settings/company`, `GET/PUT /api/settings/number-ranges`                          |
| Import        | `POST /api/import/legacy`                                                                       |

Antworten zu Belegen: `{ document, checks, invoicing }` (GET, POST, PATCH, duplicate), convert
`{ invoice, offer, checks, invoicing }`, export zusätzlich `pdf: { filename, sizeBytes, downloadPath, base64 }`,
DELETE `{ document, checks }`, `GET …/checks` `{ checks, exportable }`.

Fehler: `{ error, message, issues?, details?, checks? }` mit deutscher `message`; Statuscodes 401, 404, 409 (Nummer
vergeben, Version veraltet), 422 (ungültig; `export_blocked` mit `checks`), 502 (PDF-Dienst).

## MCP-Server

Endpunkt `POST /mcp` (Streamable HTTP, zustandslos, JSON-Antworten; `GET`/`DELETE` antworten mit 405). Jeder Aufruf
braucht eine Anmeldung, sonst 401. Tools arbeiten mit denselben Services wie die Oberfläche; Beträge sind in Cent.

**Anmeldung.** Session-Cookie oder `Authorization: Bearer <Session-Token>` (Better-Auth-Plugin `bearer`). Das Token
steht nach `POST /api/auth/sign-in/email` im Antwort-Header `set-auth-token` und gilt wie die Session 30 Tage.
TODO: langlebige API-Schlüssel je Agent über das separate Paket `@better-auth/api-key` (nicht installiert).

**Verbinden** (Beispiel Claude Code):

```bash
TOKEN=$(curl -si -X POST http://localhost:3000/api/auth/sign-in/email \
  -H 'content-type: application/json' -H 'origin: http://localhost:5173' \
  -d '{"email":"…","password":"…"}' | grep -i '^set-auth-token:' | cut -d' ' -f2 | tr -d '\r')

claude mcp add --transport http haustechnik http://localhost:3000/mcp \
  --header "Authorization: Bearer $TOKEN"
```

**Regeln für Agents.** Neue Belege sind Entwürfe, Nummern vergibt das System (Rechnungen erst mit `export_document`).
`update_document` setzt den Status nur auf `DRAFT`/`SENT` und ändert nur Belege mit diesem Status. Antworten enthalten
die Prüfungen (`checks`, im Text als „Prüfungen:“), Angebote zusätzlich `invoicing`. Fehler kommen als Tool-Fehler mit
deutscher Meldung (bei blockiertem Export inkl. der Prüfungen). Löschen gibt es per MCP nicht.

| Tool                       | Zweck                                                                      |
| -------------------------- | -------------------------------------------------------------------------- |
| `search_documents`         | Belege suchen (Filter, Freitext, Paging)                                   |
| `get_document`             | Beleg mit Positionen, Summen, Version, Prüfungen (Angebote: `invoicing`)   |
| `create_document`          | Entwurf anlegen (Angebot/Rechnung)                                         |
| `update_document`          | Felder ändern (`version` erforderlich)                                     |
| `duplicate_document`       | Beleg als neuen Entwurf kopieren                                           |
| `convert_offer_to_invoice` | Angebot → Rechnungsentwurf (auch mehrfach), Alternativen je Position wählen |
| `check_document`           | Prüfungen eines Belegs, `exportable`                                       |
| `export_document`          | Abschließen: Nummer, Status, Exportzeitpunkt, PDF (eingebettete Ressource) |
| `calculate_totals`         | Summen-Vorschau für Positionen, ohne zu speichern                          |
| `get_document_pdf`         | PDF-Vorschau als eingebettete Ressource (Base64) plus Download-Pfad        |
| `search_customers`         | Kundenstamm durchsuchen                                                    |
| `get_customer`             | Kunde laden                                                                |
| `create_customer`          | Kunde anlegen (Kundennummer automatisch)                                   |
| `get_company_settings`     | Firmendaten                                                                |
| `get_number_ranges`        | Nummernkreise (Angebote, Rechnungen, Kunden) und Zeitpunkt der Vergabe     |

**Erweitern.** Neue Tools als Modul in `src/mcp/tools/` anlegen (`defineTool` aus `src/mcp/tool.ts`) und in
`src/mcp/tools/index.ts` eintragen. Dort ist auch der Platz für die Katalog-Tools (`search_articles`, …) vermerkt.
