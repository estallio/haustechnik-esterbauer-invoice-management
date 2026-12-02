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

## REST

OpenAPI: `GET /openapi.json`. Anmeldung über Better Auth (`/api/auth/*`), danach Session-Cookie oder Bearer-Token.

| Bereich       | Endpunkte                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------- |
| System        | `GET /health`, `GET /api/me`                                                                    |
| Belege        | `GET/POST /api/documents`, `GET/PATCH/DELETE /api/documents/{id}`, `POST …/duplicate`, `POST …/convert`, `GET …/pdf` |
| Kunden        | `GET/POST /api/customers`, `GET/PATCH/DELETE /api/customers/{id}`                               |
| Einstellungen | `GET/PUT /api/settings/company`, `GET/PUT /api/settings/number-ranges`                          |
| Import        | `POST /api/import/legacy`                                                                       |

Fehler: `{ error, message, issues? }` mit deutscher `message`; Statuscodes 401, 404, 409 (Nummer vergeben, Version
veraltet, bereits verrechnet), 422, 502 (PDF-Dienst).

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

**Regeln für Agents.** Neue Belege sind Entwürfe, Nummern vergibt das System. `update_document` setzt den Status nur
auf `DRAFT`/`SENT` und ändert nur Belege mit diesem Status. Antworten enthalten Hinweise (`warnings`, z. B. geänderte
Nummer, fehlende UID des Empfängers). Fehler kommen als Tool-Fehler mit deutscher Meldung.

| Tool                       | Zweck                                                                      |
| -------------------------- | -------------------------------------------------------------------------- |
| `search_documents`         | Belege suchen (Filter, Freitext, Paging)                                   |
| `get_document`             | Beleg mit Positionen, Summen und Version laden                             |
| `create_document`          | Entwurf anlegen (Angebot/Rechnung)                                         |
| `update_document`          | Felder ändern (`version` erforderlich)                                     |
| `duplicate_document`       | Beleg als neuen Entwurf kopieren                                           |
| `convert_offer_to_invoice` | Angebot → Rechnungsentwurf, Alternativen je Position wählen                |
| `calculate_totals`         | Summen-Vorschau für Positionen, ohne zu speichern                          |
| `get_document_pdf`         | PDF als eingebettete Ressource (Base64) plus Download-Pfad                 |
| `search_customers`         | Kundenstamm durchsuchen                                                    |
| `get_customer`             | Kunde laden                                                                |
| `create_customer`          | Kunde anlegen                                                              |
| `get_company_settings`     | Firmendaten                                                                |
| `get_number_ranges`        | Nummernmuster für Angebote und Rechnungen                                  |

**Erweitern.** Neue Tools als Modul in `src/mcp/tools/` anlegen (`defineTool` aus `src/mcp/tool.ts`) und in
`src/mcp/tools/index.ts` eintragen. Dort ist auch der Platz für die Katalog-Tools (`search_articles`, …) vermerkt.
