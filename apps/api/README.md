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
pnpm --filter @hte/api user:code --email …                                  # Anmeldecode anzeigen (siehe unten)
pnpm --silent --filter @hte/api chats:export > chats.jsonl                  # Assistenten-Chats exportieren (siehe unten)
```

**Ohne Docker (nur Entwicklung):** `pnpm --filter @hte/api seed:dev` und `pnpm --filter @hte/api dev:local` – eingebettete
PGlite-Datenbank (`DATABASE_URL=pglite:./data/pglite`), Port 3300, Testbenutzer und Testdaten. Details:
[`apps/app/README.md`](../app/README.md). `pglite:` wird mit `NODE_ENV=production` abgelehnt.

Der PDF-Dienst (`apps/pdf`) muss für PDFs erreichbar sein (`PDF_SERVICE_URL`, Standard `http://localhost:3001`).
Ohne hinterlegte Firmendaten (`PUT /api/settings/company`) kann kein PDF erstellt werden.

**Dateien** (Anhänge, ausgestellte PDFs) liegen im Dateispeicher `FILE_STORAGE_DIR` (Standard `./data/files`, in Docker
das Volume `files-data` unter `/data/files`), die Metadaten in der Tabelle `files`. Grenzen: `FILE_MAX_MB` (Standard 20)
je Datei, `AGENT_FILE_MAX_MB` (Standard 5) für Agents. Der Speicher ist eine kleine Schnittstelle
(`src/services/storage.ts`: `put`/`get`/`delete`, `LocalFileStorage`); ein S3-kompatibler Speicher kann später als
weitere Implementierung dazukommen. Datenbank **und** Dateispeicher gemeinsam sichern.

**Umgebung.** Datenbank per `DATABASE_URL` (Sonderzeichen im Passwort prozent-kodieren) oder einzeln per
`DATABASE_HOST`/`DATABASE_PORT`/`DATABASE_USER`/`DATABASE_PASSWORD`/`DATABASE_NAME` (kodiert die API selbst; so macht
es `docker-compose.yml`). Mit `NODE_ENV=production` startet die API nicht, solange Platzhalter aus `.env.example`
(`change-me…` als Secret oder DB-Passwort) gesetzt sind. `PDF_TIMEOUT_MS` (Standard 20000) und `PDF_CONCURRENCY`
(Standard 4) begrenzen das PDF-Rendern. Im Container läuft `node` direkt (kein `pnpm` als PID 1, compose `init: true`);
`SIGTERM` lässt laufende Anfragen fertig laufen (max. 25 s) und schließt die Datenbank.

## Benutzer und Rollen

- **Anmeldung ohne Passwort**: `POST /api/auth/email-otp/send-verification-otp` `{ email, type: "sign-in" }` schickt einen
  6-stelligen Code, `POST /api/auth/sign-in/email-otp` `{ email, otp }` meldet an (Sitzung ein Jahr, beginnt mit jedem
  Tag der Benutzung neu). Der Code gilt 10 Minuten, einmal und für 3 Versuche und liegt nur als Hash in der Datenbank; je Adresse gibt
  es höchstens 10 Codes pro Stunde. Unbekannte Adressen bekommen dieselbe Antwort, aber keine E-Mail.
- **E-Mail** (`services/mail.ts`): ein Konto der App für Senden (SMTP) und Empfangen (IMAP), einzustellen in der App unter
  Einstellungen → E-Mail (`/api/mail-account`, nur Administratoren, Passwort verschlüsselt). Ports 465 und 993 mit TLS, alle
  anderen nur mit STARTTLS. Ohne Konto antwortet die Code-Anforderung mit 503 `MAIL_NOT_CONFIGURED`; `user:code --email …`
  zeigt dann einen Code am Server an. Ein gescheiterter Versand steht nur im Log. In der Entwicklung (`dev:local`) gilt immer
  der Code aus `DEV_LOGIN_CODE`.
- **Belege per E-Mail** (`services/documentMail.ts`): `GET /api/documents/{id}/mail-draft` schlägt Empfänger, Betreff und Text
  vor, `POST /api/documents/{id}/mails` sendet das fixierte PDF – nur Menschen, nie Agents, und nur, wenn der Beleg im
  aktuellen Stand ausgestellt ist (sonst 409). Antworten und Kopie gehen an die Büro-Adresse. Jeder Versuch steht in
  `document_mails` (Empfänger, Betreff, Zeitpunkt, PDF; kein Mail-Text).
- **Keine Registrierung**: Benutzer legt man per CLI an:
  `pnpm --filter @hte/api user:create --email anna@example.com --name "Anna" [--role admin|user]` (im Container
  `docker compose exec api pnpm user:create …`). Der erste Benutzer einer Installation wird **Administrator**. `--update`
  ändert Rolle oder Adresse (`--new-email`) oder beendet alle Sitzungen (`--sign-out`); API-Schlüssel bleiben gültig.
  `user:delete --email … --yes` entfernt den Benutzer samt Sitzungen, Schlüsseln und Chats, nicht aber seine Belege.
- **Rollen** `admin` / `user` (Spalte `user.role`, nie per Anfrage setzbar). Nur Administratoren dürfen Firmendaten,
  Nummernkreise und App-Einstellungen ändern, Altdaten importieren, den **Inhalt ausgestellter Belege** ändern sowie
  ausgestellte Rechnungen löschen oder umnummerieren (mit Bestätigung). Sonst 403 `forbidden`. Den **Status** setzen
  alle (auch bei ausgestellten Belegen). `GET /api/me` liefert `role` und `authMethod`.
- **API-Schlüssel** (`@better-auth/api-key`) für Agents: angemeldet `POST /api/auth/api-key/create` mit
  `{ "name": "Claude" }` → `{ key: "hte_…" }` (nur einmal sichtbar; Liste/Löschen unter `/api/auth/api-key/*`). Senden
  als `x-api-key: hte_…` oder `Authorization: Bearer hte_…`. Jeder Schlüssel hat den Scope `agent` und unterliegt auf
  REST und MCP den **Agent-Regeln** (unten) – auch wenn er einem Administrator gehört. Schlüssel öffnen keine
  Better-Auth-Endpunkte (keine Session), Ratenbegrenzung 600 Anfragen/Minute.

## Regeln

- **Frei bearbeitbar + Prüfungen**: Speichern scheitert nur an strukturell ungültigen Eingaben, an einer Nummer, die
  ein anderer Beleg hat (409), oder an einer veralteten Version (409). Alles andere melden die Prüfungen
  (`runChecks` aus `@hte/shared`: `{ code, severity: info|warning|error, message, path? }`). Sie stehen in jeder
  Antwort zu Belegen (`checks`); Fehler (`error`) verhindern nur das Ausstellen.
- **Ausstellen** (Rechnung ausstellen, `POST …/issue`, `src/services/issue.ts`): erzeugt das **endgültige PDF** und
  **fixiert** es (Datei `kind: issued_pdf`, unveränderlich), vergibt die Nummer, falls keine gesetzt ist. Drei Schritte
  ohne lange Sperren: (1) kurze Transaktion: Prüfungen (Fehler → 422 `issue_blocked` mit `checks`), Rechnungsdatum vor
  heute → Ausstellungsdatum (Hinweis `DATE_SET_TO_ISSUE_DATE`), nächste Nummer reservieren (falls keine); (2) PDF rendern
  (Zeitlimit 20 s, höchstens `PDF_CONCURRENCY` gleichzeitig, sonst 503 `busy`); (3) kurze Transaktion: Status `DRAFT` →
  `SENT`, `issuedAt` (erstes Ausstellen), Nummer als verbraucht vermerken, PDF als Datei speichern, Protokolleintrag.
  Schlägt (2) oder (3) fehl, wird Schritt 1 zurückgenommen: Datum wie vorher, Nummer wieder frei – außer es wurde
  inzwischen eine höhere vergeben (sonst bliebe eine Lücke): dann behält der Entwurf seine Nummer für den nächsten
  Versuch. Die `version` zählt dabei weiter, also den Beleg danach neu laden. Wurde der Beleg währenddessen geändert:
  409. Erneutes Ausstellen speichert ein weiteres PDF (die früheren bleiben).
- **PDF**: `GET …/preview.pdf` = **Vorschau** des aktuellen Stands, für jeden Beleg in jedem Zustand; stellt nie aus,
  speichert nichts (Dateiname `…_Vorschau.pdf`). `GET …/pdf` = das beim Ausstellen **fixierte PDF** (404 mit Hinweis auf
  die Vorschau, wenn nie ausgestellt).
- **Nummern**: Angebote bekommen ihre Nummer beim Anlegen, Rechnungen erst beim **Ausstellen** (je Belegart einstellbar:
  `assignOn: 'create' | 'issue'` im Nummernkreis). Nummern bleiben manuell änderbar; eine gesetzte Nummer ist für ihren
  Beleg reserviert (`document_numbers`). **Ausgestellte Nummern sind verbraucht** (`issued_numbers`, § 11 UStG): Sie
  werden nie wieder vergeben – auch nicht nach Löschen oder Umnummerieren – und zählen für die nächste Nummer.
- **Status frei setzbar** (auch `SENT`/`PAID`/`CANCELLED` ohne Ausstellen). Ist eine Rechnung als „Wartet auf Zahlung“
  oder „Bezahlt“ markiert, aber nicht ausgestellt, meldet die Prüfung `STATUS_NOT_ISSUED` eine **Warnung**.
- **Leistungszeitraum** optional: fehlt er auf einer Rechnung, gibt es nur die Warnung `SERVICE_PERIOD_MISSING`.
- **Ausgestellte Rechnungen löschen/umnummerieren** bleibt möglich, aber nur mit `confirm: true` (PATCH-Body bzw.
  `DELETE …?confirm=true&reason=…`) und als Administrator; ohne Bestätigung 409 `confirmation_required` mit der
  Fehler-Prüfung `ISSUED_INVOICE_DELETE`/`ISSUED_INVOICE_RENUMBER` (Empfehlung: stornieren + Gutschrift). Die alte
  Nummer bleibt gesperrt (`NUMBER_RETIRED`).
- **Ausgestellte Belege inhaltlich ändern** (alles außer dem Status) dürfen nur Administratoren; die Änderung wird als
  `edit` protokolliert (geänderte Felder, optional `reason`). Die Liste meldet `changedAfterIssue: true` („nach
  Ausstellung geändert“, auch nach dem Umnummerieren), bis der Beleg erneut ausgestellt wird – das fixierte PDF bleibt unverändert.
- **Protokoll** (`audit_log`, nur anfügen – UPDATE/DELETE/TRUNCATE lehnt ein Trigger ab): Ausstellen (`issue`, mit
  Datei-ID und SHA-256 des PDFs), inhaltliche Änderungen (`edit`), Umnummerieren und Löschen ausgestellter Belege (mit Begründung, Benutzer,
  Agent/Mensch; beim Löschen eine Kopie des Belegs für die Aufbewahrung), importierte Nummern. Einträge von vor der
  Umbenennung heißen `export`.
- **Agent-Regeln** (MCP-Tools immer, REST mit API-Schlüssel): nur Entwürfe anlegen (Status `DRAFT`, Nummern vom System);
  nur **nie ausgestellte Entwürfe** ändern und löschen; keine Nummern, Status nur `DRAFT`; Dateien anhängen, aber nicht
  umbenennen/löschen; keine Kunden/Standorte löschen, keine Einstellungen, kein Import; **ausstellen
  dürfen sie** (Nummer, fixiertes PDF, Status `SENT`). Geprüft in derselben Transaktion wie die Änderung.
  Verstöße: 403 `forbidden` bzw. MCP-Tool-Fehler.
- **Eingaben**: Request-Body höchstens 1 MB (Import 50 MB; Datei-Uploads `FILE_MAX_MB` + Rand; `/mcp` passend zu
  `AGENT_FILE_MAX_MB` in Base64; sonst 413). Menge ±1.000.000, Einzelpreis ±10 Mio. €, Rabatt ±999,99 %, Belegsumme
  ≤ 10 Mrd. € – darüber 422 statt Überlauf. Die Freitextsuche (`q`) durchsucht nur Titel und Texte der
  Positionen/Alternativen, keine JSON-Schlüssel.
- **Angebot → Rechnung**: erzeugt einfach einen Rechnungsentwurf (Angebot → „Verrechnet“); mehrfaches Umwandeln ist
  möglich, ohne Teilrechnungslogik.
- **Übergang der Steuerschuld** (`reverseCharge`, § 19 Abs. 1a UStG) ist **erweitert/ausgeblendet**: Standard `false`,
  dann ändert sich nichts; nur bei Bedarf setzen (USt. 0, UID des Empfängers Pflicht, Hinweis im PDF). Unabhängig davon
  ist die UID des Empfängers bei Rechnungen über 10.000 € brutto an Unternehmen ein Fehler (`RECIPIENT_UID_MISSING`).
- **Standorte** (Baustellen/Adressen) je Kunde. Belege verknüpfen einen Standort (`siteId`) und speichern eine
  Momentaufnahme (`site`, wie `customer`; derzeit nicht im PDF). `siteId` ohne `customerId` setzt auch den Kunden; ein
  Standort eines anderen Kunden ist 422; wird der Kunde gewechselt, fällt ein fremder Standort weg.
- **Dateien** je Beleg und je Kunde (Upload multipart, Liste, Download, Umbenennen, Löschen). Erlaubt: PDF, Bilder (JPEG,
  PNG, WebP, GIF, HEIC), Text/CSV, E-Mail, ZIP, Word/Excel/OpenDocument; PDF und Bilder werden inline ausgeliefert, alles
  andere als Download (`nosniff`). Ausgestellte PDFs (`issued_pdf`) sind unveränderlich (403 bei Umbenennen/Löschen).
- **Löschen ist endgültig** (Belege, Kunden, Standorte, Dateien). Ein gelöschter Beleg nimmt seine Nummernreservierung
  und seine hochgeladenen Dateien mit; wird eine nie ausgestellte Nummer frei, meldet die Antwort `NUMBER_FREED`
  („Rechnungsnummer 2027-018 wird frei – Lücke im Nummernkreis.“), bei ausgestellten `NUMBER_RETIRED`. **Ausgestellte
  PDFs bleiben** zur Aufbewahrung (BAO) erhalten – zusammen mit dem Protokoll; sie erscheinen in keiner Liste mehr, sind
  aber per Datei-ID (`GET /api/files/{id}`, ID aus dem Protokolleintrag `issue`) abrufbar. Rechnungen eines gelöschten
  Angebots bleiben (Verweis → `null`); Belege eines gelöschten Kunden behalten ihre Kunden- und Standortdaten; Kunden
  nehmen ihre Standorte und Dateien mit.
- **Kundennummern** kommen aus dem Nummernkreis `CUSTOMER` (Standard `K-{SEQ:4}`), sind änderbar und eindeutig (409).

## REST

OpenAPI: `GET /openapi.json`. Anmeldung über Better Auth (`/api/auth/sign-in/email-otp`), danach Session-Cookie oder
Bearer-Token.

| Bereich       | Endpunkte                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------- |
| System        | `GET /health`, `GET /api/me`                                                                    |
| Belege        | `GET/POST /api/documents`, `GET/PATCH/DELETE /api/documents/{id}`, `POST …/duplicate`, `POST …/convert`, `POST …/issue`, `GET …/checks`, `GET …/pdf` (ausgestellt), `GET …/preview.pdf` (Vorschau), `POST …/group-items`, `POST …/copy-items` |
| Kunden        | `GET/POST /api/customers`, `GET/PATCH/DELETE /api/customers/{id}`, `GET …/overview`, `GET/POST …/sites`, `PATCH/DELETE …/sites/{siteId}` |
| Dateien       | `GET/POST /api/documents/{id}/files`, `GET/POST /api/customers/{id}/files` (Upload `multipart/form-data`, Feld `file`, optional `filename`), `GET/PATCH/DELETE /api/files/{fileId}`, `GET /api/files/{fileId}/content` |
| Auswertungen  | `GET /api/number-gaps?type=&year=`, `GET /api/items/search?q=&kinds=&documentType=&customerId=&limit=` |
| Einstellungen | `GET/PUT /api/settings/company`, `GET/PUT /api/settings/number-ranges` |
| Import        | `POST /api/import/legacy`                                                                       |
| Assistent     | `GET /api/assistant/chats?limit=&offset=`, `GET/PUT/DELETE /api/assistant/chats/{id}` (nur Session, siehe unten) |

Antworten zu Belegen: `{ document, checks }` (GET, POST, PATCH, duplicate, group-items, copy-items), convert
`{ invoice, offer, checks }`, issue zusätzlich `file` (das fixierte PDF), DELETE `{ document, checks }`,
`GET …/checks` `{ checks, issuable }`. Der Belegrabatt wird per PATCH (`discountPercent`) gesetzt.

Fehler (überall gleich, auch 401 und ungültiges JSON): `{ error, message, issues?, details?, checks? }` mit deutscher
`message`; Statuscodes 400 (`invalid_json`), 401 (`unauthorized`), 403 (`forbidden`), 404, 409 (Nummer vergeben,
Version veraltet, `confirmation_required`), 413 (`payload_too_large`), 422 (ungültig; `issue_blocked` mit `checks`),
429 (API-Schlüssel), 502 (PDF-Dienst), 503 (`busy`). Ausnahme: die Endpunkte von Better Auth unter `/api/auth/*`
antworten in deren Format (`{ code, message }`).

**Assistenten-Chats.** Der In-App-Assistent speichert jeden Chat pro Benutzer (Tabelle `assistant_chats`), damit er sich
wieder öffnen, weiterführen und auswerten lässt. Jeder sieht und ändert **nur eigene** Chats; eine fremde oder unbekannte
ID ergibt 404. Nur mit Session – API-Schlüssel bekommen 403, MCP hat keine Chat-Tools.

- `GET /api/assistant/chats?limit=50&offset=0` → `{ items: [{ id, title, messageCount, createdAt, updatedAt }], total }`,
  zuletzt geänderte zuerst.
- `GET /api/assistant/chats/{id}` → `{ id, title, messageCount, createdAt, updatedAt, messages }`.
- `PUT /api/assistant/chats/{id}` mit `{ title, messages }` legt an oder ersetzt (Antwort wie ein Listeneintrag). Die ID
  wählt der Browser (`^[A-Za-z0-9_-]{1,64}$`); `title` 1–200 Zeichen (getrimmt); `messages` 1–1000 AI-SDK-`UIMessage`s
  (`id`, `role` `user|assistant|system`, `parts`; alles Weitere wird unverändert gespeichert). Bis 8 MB, sonst 413.
- `DELETE /api/assistant/chats/{id}` → 204.

**Export** für Evals, Few-Shot-Beispiele und Auswertungen: `pnpm --silent --filter @hte/api chats:export [--user
<email>] [--since <JJJJ-MM-TT>] > chats.jsonl` (im Container `docker compose exec api node --import tsx
src/cli/chats-export.ts …`). JSON Lines, eine Zeile je Chat: `{ chatId, userEmail, title, createdAt, updatedAt,
messageCount, messages }`; `--since` = ab diesem Tag geändert (00:00 UTC). Nur die Daten gehen nach stdout, Fortschritt und
Fehler nach stderr. Mit PGlite (`dev:local`) vorher die API stoppen.

**Datenschutz.** Chats enthalten Kundendaten (Namen, Adressen, Beträge, Belegtexte). Sie liegen in der Datenbank, sind
damit Teil der normalen Datenbanksicherung und werden mit ihrem Benutzer gelöscht. Exportdateien wie eine Sicherung
behandeln.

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

**In-App-Assistent (`apps/agent`)** nutzt `/mcp` nur zum **Lesen**. Änderungen führt er als Client-Aktionen im Browser aus –
mit der Sitzung des Benutzers über die normalen REST-Endpunkte (gleiche Rechte wie die Oberfläche, sichtbar und rückgängig zu
machen; Ausstellen/Löschen nach Bestätigung). Für externe Agents ändert sich dadurch nichts.

**Regeln für Agents.** Siehe „Agent-Regeln“ oben: Entwürfe anlegen, nie ausgestellte Entwürfe ändern und löschen
(`update_document` hat keine Felder für Nummer, Bestätigung oder andere Status); `issue_document` stellt aus.
Antworten enthalten die Prüfungen (`checks`, im Text als „Prüfungen:“). Fehler kommen als Tool-Fehler
mit deutscher Meldung (bei blockiertem Ausstellen inkl. der Prüfungen). PDFs und Dateien kommen als eingebettete
Ressource (Base64).

| Tool                       | Zweck                                                                      |
| -------------------------- | -------------------------------------------------------------------------- |
| `search_documents`         | Belege suchen (Filter, Freitext, Paging)                                   |
| `get_document`             | Beleg mit Positionen, Summen, Version, Prüfungen                           |
| `create_document`          | Entwurf anlegen (Angebot/Rechnung; Kunde, Standort)                        |
| `update_document`          | Felder ändern (`version` erforderlich)                                     |
| `duplicate_document`       | Beleg als neuen Entwurf kopieren                                           |
| `delete_document`          | Nie ausgestellten Entwurf endgültig löschen                                |
| `convert_offer_to_invoice` | Angebot → Rechnungsentwurf, Alternativen je Position wählen                |
| `check_document`           | Prüfungen eines Belegs, `issuable`                                         |
| `issue_document`           | Ausstellen: endgültiges PDF fixieren, Nummer, Status |
| `preview_document_pdf`     | PDF-Vorschau des aktuellen Stands (jeder Beleg; stellt nicht aus)           |
| `get_issued_pdf`           | Beim Ausstellen fixiertes PDF                                              |
| `calculate_totals`         | Summen-Vorschau für Positionen, ohne zu speichern                          |
| `set_document_discount`    | Belegrabatt setzen                                                         |
| `convert_items_to_groups`  | Beleg ohne Gruppen in Gruppen umwandeln (Zuordnung oder eine Gruppe)       |
| `copy_items`               | Gruppen/Positionen/Alternativen/Texte aus einem anderen Beleg übernehmen   |
| `search_items`             | Positionen, Alternativen und Texte aller Belege suchen (Preise, Quelle)    |
| `find_number_gaps`         | Fehlende, gelöschte und umnummerierte Nummern je Jahr                      |
| `search_customers`         | Kundenstamm durchsuchen                                                    |
| `get_customer`             | Kunde laden                                                                |
| `create_customer`          | Kunde anlegen (Kundennummer automatisch)                                   |
| `customer_overview`        | Kundenübersicht: Belege, offene Rechnungen, Summen, Standorte, Aktivität    |
| `list_customer_sites`      | Standorte eines Kunden                                                     |
| `create_customer_site`     | Standort anlegen                                                           |
| `update_customer_site`     | Standort ändern                                                            |
| `list_files`               | Dateien eines Belegs oder Kunden                                           |
| `get_file`                 | Datei laden (Metadaten + Inhalt)                                           |
| `attach_file`              | Datei als Base64 anhängen (Größe begrenzt)                                 |
| `get_company_settings`     | Firmendaten                                                                |
| `get_number_ranges`        | Nummernkreise (Angebote, Rechnungen, Kunden) und Zeitpunkt der Vergabe     |

**Erweitern.** Neue Tools als Modul in `src/mcp/tools/` anlegen (`defineTool` aus `src/mcp/tool.ts`) und in
`src/mcp/tools/index.ts` eintragen. Dort ist auch der Platz für die Katalog-Tools (`search_articles`, …) vermerkt.
