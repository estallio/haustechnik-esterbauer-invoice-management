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
pnpm --filter @hte/api db:generate --name <name>   # neue Migration nach Schema-Änderung (drizzle-kit)
pnpm --filter @hte/api user:create --email … --name … [--role admin|user]   # Benutzer anlegen (siehe unten)
```

Der PDF-Dienst (`apps/pdf`) muss für PDFs erreichbar sein (`PDF_SERVICE_URL`, Standard `http://localhost:3001`).
Ohne hinterlegte Firmendaten (`PUT /api/settings/company`) kann kein PDF erstellt werden.

**Umgebung.** Datenbank per `DATABASE_URL` (Sonderzeichen im Passwort prozent-kodieren) oder einzeln per
`DATABASE_HOST`/`DATABASE_PORT`/`DATABASE_USER`/`DATABASE_PASSWORD`/`DATABASE_NAME` (kodiert die API selbst; so macht
es `docker-compose.yml`). Mit `NODE_ENV=production` startet die API nicht, solange Platzhalter aus `.env.example`
(`change-me…` als Secret oder DB-Passwort) gesetzt sind. `PDF_TIMEOUT_MS` (Standard 20000) und `PDF_CONCURRENCY`
(Standard 4) begrenzen das PDF-Rendern. Im Container läuft `node` direkt (kein `pnpm` als PID 1, compose `init: true`);
`SIGTERM` lässt laufende Anfragen fertig laufen (max. 25 s) und schließt die Datenbank.

## Benutzer und Rollen

- **Registrierung geschlossen** (`AUTH_SIGN_UP_ENABLED=false`, Standard): Nur das allererste Konto kann sich über
  `POST /api/auth/sign-up/email` registrieren und wird **Administrator**. Weitere Benutzer legt man per CLI an:
  `pnpm --filter @hte/api user:create --email anna@example.com --name "Anna" [--role admin|user]` (im Container
  `docker compose exec -it api pnpm user:create …`). Das Passwort wird verdeckt abgefragt, per `--password-stdin` oder
  `HTE_USER_PASSWORD` übergeben (nie als Argument). `--update` setzt Passwort und/oder Rolle eines bestehenden Benutzers.
- **Rollen** `admin` / `user` (Spalte `user.role`, bei der Registrierung nicht wählbar). Nur Administratoren dürfen
  Firmendaten, Nummernkreise und App-Einstellungen ändern, Altdaten importieren sowie exportierte Rechnungen löschen
  oder umnummerieren. Sonst 403 `forbidden`. `GET /api/me` liefert `role` und `authMethod`.
- **API-Schlüssel** (`@better-auth/api-key`) für Agents: angemeldet `POST /api/auth/api-key/create` mit
  `{ "name": "Claude" }` → `{ key: "hte_…" }` (nur einmal sichtbar; Liste/Löschen unter `/api/auth/api-key/*`). Senden
  als `x-api-key: hte_…` oder `Authorization: Bearer hte_…`. Jeder Schlüssel hat den Scope `agent` und unterliegt auf
  REST und MCP den **Agent-Regeln** (unten) – auch wenn er einem Administrator gehört. Schlüssel öffnen keine
  Better-Auth-Endpunkte (keine Session), Ratenbegrenzung 600 Anfragen/Minute.

## Regeln

- **Frei bearbeitbar + Prüfungen**: Speichern scheitert nur an strukturell ungültigen Eingaben, an einer Nummer, die
  ein anderer Beleg hat (409), oder an einer veralteten Version (409). Alles andere melden die Prüfungen
  (`runChecks` aus `@hte/shared`: `{ code, severity: info|warning|error, message, path? }`). Sie stehen in jeder
  Antwort zu Belegen (`checks`); Fehler (`error`) verhindern nur den Export.
- **Nummern**: Angebote bekommen ihre Nummer beim Anlegen, Rechnungen erst beim **Export** (je Belegart einstellbar:
  `assignOn: 'create' | 'export'` im Nummernkreis). Nummern bleiben manuell änderbar; eine gesetzte Nummer ist für
  ihren Beleg reserviert (`document_numbers`). **Exportierte Nummern sind verbraucht** (`issued_numbers`, § 11 UStG):
  Sie werden nie wieder vergeben – auch nicht nach Löschen oder Umnummerieren – und zählen für die nächste Nummer.
- **Export** (`POST …/export`, `src/services/export.ts`) in drei Schritten, ohne lange Sperren: (1) kurze Transaktion:
  Prüfungen (Fehler → 422 `export_blocked` mit `checks`), Rechnungsdatum vor heute → Exportdatum (Hinweis
  `DATE_SET_TO_EXPORT_DATE`), nächste Nummer reservieren (falls keine); (2) PDF rendern (Zeitlimit 20 s, höchstens
  `PDF_CONCURRENCY` gleichzeitig, sonst 503 `busy`); (3) kurze Transaktion: Status `DRAFT` → `SENT` („Beim Kunden“ /
  „Wartet auf Zahlung“), `exportedAt` (erster Export), Nummer als verbraucht vermerken, **PDF speichern**
  (`document_exports`), Protokolleintrag. Schlägt das PDF fehl, wird Schritt 1 zurückgenommen (Nummer, Datum, Version) –
  keine Nummer verbraucht. Wurde der Beleg währenddessen geändert: 409.
- **PDF** (`GET …/pdf`): bei exportierten Belegen das gespeicherte PDF des letzten Exports (so wie ausgestellt, Header
  `X-Pdf-Source: stored`), sonst bzw. mit `?preview=true` eine neue Vorschau des aktuellen Stands (`preview`).
- **Rechnungsstatus**: `SENT`/`PAID`/`CANCELLED` erst nach dem Export (sonst 422 `status_requires_export` mit der
  Prüfung `STATUS_REQUIRES_EXPORT`); zurück auf `DRAFT` geht immer. Angebote haben diese Regel nicht.
- **Exportierte Rechnungen löschen/umnummerieren** bleibt möglich, aber nur mit `confirm: true` (PATCH-Body bzw.
  `DELETE …?confirm=true&reason=…`) und als Administrator; ohne Bestätigung 409 `confirmation_required` mit der
  Fehler-Prüfung `EXPORTED_INVOICE_DELETE`/`EXPORTED_INVOICE_RENUMBER` (Empfehlung: stornieren + Gutschrift). Die alte
  Nummer bleibt gesperrt (`NUMBER_RETIRED`).
- **Protokoll** (`audit_log`, nur anfügen – UPDATE/DELETE/TRUNCATE lehnt ein Trigger ab): Export, Umnummerieren und
  Löschen exportierter Belege (mit Begründung, Benutzer, Agent/Mensch; beim Löschen eine Kopie des Belegs für die
  Aufbewahrung), importierte Nummern.
- **Agent-Regeln** (MCP-Tools immer, REST mit API-Schlüssel): nur Entwürfe anlegen (Status `DRAFT`, Nummern vom
  System), nur nie exportierte Entwürfe ändern, keine Nummern, Status nur `DRAFT`, nicht löschen, keine Einstellungen,
  kein Import; exportieren nur, wenn ein Administrator `agentsMayExport` aktiviert (`PUT /api/settings/app`). Geprüft
  in derselben Transaktion wie die Änderung. Verstöße: 403 `forbidden` bzw. MCP-Tool-Fehler.
- **Eingaben**: Request-Body höchstens 1 MB (Import 50 MB, sonst 413). Menge ±1.000.000, Einzelpreis ±10 Mio. €,
  Rabatt ±999,99 %, Belegsumme ≤ 10 Mrd. € – darüber 422 statt Überlauf. Die Freitextsuche (`q`) durchsucht nur Titel
  und Texte der Positionen/Alternativen, keine JSON-Schlüssel.
- **Teilrechnungen**: Ein Angebot kann beliebig oft umgewandelt werden; es bleibt nach der ersten Umwandlung
  `INVOICED`. Antworten zu Angeboten enthalten `invoicing` (Rechnungen aus dem Angebot, verrechneter Betrag ohne
  stornierte Rechnungen, Rest).
- **Löschen ist endgültig** (Belege und Kunden). Die Nummernreservierung verschwindet mit dem Beleg; wird eine nie
  exportierte Nummer frei, meldet die Antwort `NUMBER_FREED` („Rechnungsnummer 2027-018 wird frei – Lücke im
  Nummernkreis.“), bei exportierten `NUMBER_RETIRED`.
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
| Einstellungen | `GET/PUT /api/settings/company`, `GET/PUT /api/settings/number-ranges`, `GET/PUT /api/settings/app` |
| Import        | `POST /api/import/legacy`                                                                       |

Antworten zu Belegen: `{ document, checks, invoicing }` (GET, POST, PATCH, duplicate), convert
`{ invoice, offer, checks, invoicing }`, export zusätzlich `pdf: { filename, sizeBytes, downloadPath, base64 }`,
DELETE `{ document, checks }`, `GET …/checks` `{ checks, exportable }`.

Fehler (überall gleich, auch 401 und ungültiges JSON): `{ error, message, issues?, details?, checks? }` mit deutscher
`message`; Statuscodes 400 (`invalid_json`), 401 (`unauthorized`), 403 (`forbidden`), 404, 409 (Nummer vergeben,
Version veraltet, `confirmation_required`), 413 (`payload_too_large`), 422 (ungültig; `export_blocked`,
`status_requires_export` mit `checks`), 429 (API-Schlüssel), 502 (PDF-Dienst), 503 (`busy`). Ausnahme: die Endpunkte
von Better Auth unter `/api/auth/*` antworten in deren Format (`{ code, message }`).

## MCP-Server

Endpunkt `POST /mcp` (Streamable HTTP, zustandslos, JSON-Antworten; `GET`/`DELETE` antworten mit 405). Jeder Aufruf
braucht eine Anmeldung, sonst 401. Tools arbeiten mit denselben Services wie die Oberfläche; Beträge sind in Cent.

**Anmeldung.** Empfohlen: API-Schlüssel (`x-api-key: hte_…` oder `Authorization: Bearer hte_…`, siehe oben). Ein
Session-Cookie bzw. Session-Token (`Authorization: Bearer <set-auth-token>`) funktioniert weiterhin – MCP-Tools
handeln aber **immer als Agent**, egal wie angemeldet.

**Verbinden** (Beispiel Claude Code):

```bash
KEY=$(curl -s -X POST http://localhost:3000/api/auth/api-key/create -b cookies.txt \
  -H 'content-type: application/json' -H 'origin: http://localhost:5173' -d '{"name":"Claude"}' | jq -r .key)

claude mcp add --transport http haustechnik http://localhost:3000/mcp --header "Authorization: Bearer $KEY"
```

**Regeln für Agents.** Siehe „Agent-Regeln“ oben: Entwürfe anlegen und nie exportierte Entwürfe ändern
(`update_document` hat keine Felder für Nummer, Bestätigung oder andere Status); `export_document` nur mit
`agentsMayExport`. Antworten enthalten die Prüfungen (`checks`, im Text als „Prüfungen:“), Angebote zusätzlich
`invoicing`. Fehler kommen als Tool-Fehler mit deutscher Meldung (bei blockiertem Export inkl. der Prüfungen).
Löschen gibt es per MCP nicht.

| Tool                       | Zweck                                                                      |
| -------------------------- | -------------------------------------------------------------------------- |
| `search_documents`         | Belege suchen (Filter, Freitext, Paging)                                   |
| `get_document`             | Beleg mit Positionen, Summen, Version, Prüfungen (Angebote: `invoicing`)   |
| `create_document`          | Entwurf anlegen (Angebot/Rechnung)                                         |
| `update_document`          | Felder ändern (`version` erforderlich)                                     |
| `duplicate_document`       | Beleg als neuen Entwurf kopieren                                           |
| `convert_offer_to_invoice` | Angebot → Rechnungsentwurf (auch mehrfach), Alternativen je Position wählen |
| `check_document`           | Prüfungen eines Belegs, `exportable`                                       |
| `export_document`          | Abschließen: Nummer, Status, Exportzeitpunkt, PDF (nur mit `agentsMayExport`) |
| `calculate_totals`         | Summen-Vorschau für Positionen, ohne zu speichern                          |
| `get_document_pdf`         | Gespeichertes Export-PDF bzw. Vorschau (`preview`), eingebettet (Base64)   |
| `search_customers`         | Kundenstamm durchsuchen                                                    |
| `get_customer`             | Kunde laden                                                                |
| `create_customer`          | Kunde anlegen (Kundennummer automatisch)                                   |
| `get_company_settings`     | Firmendaten                                                                |
| `get_number_ranges`        | Nummernkreise (Angebote, Rechnungen, Kunden) und Zeitpunkt der Vergabe     |

**Erweitern.** Neue Tools als Modul in `src/mcp/tools/` anlegen (`defineTool` aus `src/mcp/tool.ts`) und in
`src/mcp/tools/index.ts` eintragen. Dort ist auch der Platz für die Katalog-Tools (`search_articles`, …) vermerkt.
