# Konzept: KI-Assistent in der App

Stand 03.12.2026 (Phase 3: volle Parität, Dialog, direkt handeln mit Rückgängig). Ergänzt [ANFORDERUNGEN.md § 5](ANFORDERUNGEN.md) und [MODERNISIERUNG.md](MODERNISIERUNG.md).
Versionen und Preise wurden am 02.12.2026 geprüft und ändern sich schnell. Vor der Umsetzung erneut prüfen.

## 1. Ziel

Ein Assistent im rechten Kontextbereich („Variante 4 · Übersichtlich“: Details | Vorschau | **Assistent**).
Der Installateur kann ihm schreiben oder ihn **ansprechen**:

- Push-to-Talk mit Wellenform-Animation, das Transkript landet bearbeitbar im Eingabefeld.
- Der Assistent beantwortet Fragen und **steuert die Oberfläche**: Er öffnet Seiten, öffnet mehrere Tabs nebeneinander
  und setzt Filter.
- Er **kann alles, was die Oberfläche kann**, und arbeitet im **Dialog, Schritt für Schritt**: fragt nach, wenn etwas
  fehlt („Für welchen Kunden?“), legt den Kunden an, fragt „Passt das so?“, legt die Rechnung an und füllt sie mit dem
  Benutzer per Sprache/Text.
- **Er handelt direkt als der angemeldete Benutzer** (Entscheidung 03.12.2026, statt Freigabekarte je Änderung): die
  Änderung erscheint sofort dort, wo sie passiert (Tab wird geöffnet, Zeilen/Felder kurz hervorgehoben „vom
  Assistenten“), und ist **rückgängig zu machen** (im Chat „Rückgängig“, im Editor Strg Z). Nur **Ausstellen** und
  **Löschen** von Bestehendem bestätigt der Benutzer vorher auf einer Karte (§ 5). Externe Agents (MCP, API-Schlüssel)
  bleiben eingeschränkt (Agent-Regeln der API).

### User Stories

| # | „Ich sage …“ | Assistent tut |
|---|---|---|
| 1 | „Zeig mir alle offenen Rechnungen von Huber.“ | Öffnet die Belegliste mit Filter Kunde = Huber, Status ≠ Bezahlt. |
| 2 | „Vergleich die letzten drei Angebote für Badsanierung.“ | Sucht die Angebote und öffnet 3 Tabs in einer geteilten Ansicht. |
| 3 | „Fehlen Rechnungsnummern heuer?“ | Liefert die Lücken im Nummernkreis mit Ursache als Tabelle im Chat, mit Links. |
| 4 | „Wie steht's mit Kunde Maier, welche Baustellen?“ | Zeigt Status, Baustellen, offene Angebote/Posten und öffnet den Kunden-Tab. |
| 5 | „Mach ein Angebot für Gruber wie das von Berger, Heizkörpertausch.“ | Sucht Kunde und Vorbeleg, legt den Entwurf an, übernimmt Positionen (`copy_items`), öffnet ihn – mit Rückgängig. |
| 6 | „Gliedere das Angebot in Gruppen.“ | `convert_to_groups` im Editor (ein Rückgängig-Schritt), neue Gruppen hervorgehoben. |
| 7 | „Übernimm den Text zur Druckprobe aus dem Angebot 2026-031.“ | `search_items` → `copy_items` in den offenen Beleg. |
| 8 | „Material für 2 Heizkörper 600 × 1000.“ | Durchsucht Kataloge (`search_articles`, `compare_prices`), fügt den Artikel ein (`insert_article`); den Preis rechnet die App (EK + Aufschlag). |
| 9 | „10 % Rabatt auf das ganze Angebot.“ | `update_document { discountPercent: 10 }`; die neue Summe rechnet die App. |
| 10 | „Leg mir eine neue Rechnung an.“ → „Für einen neuen Kunden: Hans Maier, …“ | `ask_user` → `create_customer` → „Passt das so?“ → `create_document` (Tab öffnet sich) → „Welche Positionen?“ → `add_positions`, `update_item` („Position 1 auf 5 Stunden“) … |

## 2. Vorbild s4e-platform (eigenes Projekt, nur gelesen)

**Was es tut:**

- **Frontend**
  - Gemeinsames `packages/ui`: assistant-ui + AI SDK v7 (`ai` 7.0, `@ai-sdk/react` 4.0).
  - `ChatComposer` mit Mikrofon-Knopf. Während der Aufnahme ersetzt eine Leiste die Bedienelemente: Abbrechen,
    `RecordingWaveform`, Stopp.
  - „Senden“ während der Aufnahme sendet automatisch, sobald das Transkript da ist. Escape bricht ab.
- **`use-transcription.ts`**
  - Kleine Zustandsmaschine: `idle → starting → recording → transcribing → idle | error`.
  - `getUserMedia` + `MediaRecorder` + `AnalyserNode`, `AbortController`, sauberes Freigeben der Mikrofon-Spuren.
  - Die Transkriptionsfunktion wird injiziert, damit der Hook vom Anbieter unabhängig bleibt.
- **`RecordingWaveform.tsx` / `VoiceWave.tsx`**: Canvas mit Spitzenpegeln in einem rollierenden Puffer.
  - Zeitbasiertes Scrollen (48 px/s, ruckelt nicht bei 120 Hz), DPR-scharf.
  - Zweifarbig (leise/aktiv), Farben aus CSS-Tokens, `aria-hidden`.
- **Transkription**: `apps/studio/app/api/transcribe/route.ts` ist ein dünner BFF-Proxy auf `internal-api
  /media/transcribe`.
  - Dort läuft Mistral Voxtral (`voxtral-mini-transcribe-3-0`), Limit 25 MB.
  - Es wird nichts gespeichert. Anbieterfehler werden nur geloggt, nicht an den Client weitergegeben.
- **Chat-Backend**: Hono + Mastra 1.86 (`@mastra/ai-sdk` `handleChatStream`, `@mastra/pg`, `@mastra/mcp`).
  - Der Next-Proxy `chat/[...path]/route.ts` hängt das Token serverseitig an und reicht den Stream **ungepuffert**
    durch.
  - Agents liegen dateibasiert vor (`config.ts`, `instructions.md`, `tools/`). Memory liegt in Postgres (Schema
    `mastra`).
  - Der `RequestContext` trägt die Rechte. Tools rufen die Service-Schicht im Prozess auf.
- **Kontext und Freigaben**
  - Die **aktuelle Ansicht** (`active_view`) geht mit jedem Request mit und wird nicht im Thread gespeichert
    (ADR-0068).
  - Bei der Fortsetzung prüft `tool-approvals.ts` jede Freigabe erneut gegen die aktuellen Rechte und die aktive
    Ansicht.
  - Dazu kommen Mastras `ask_user` und „Durable Agents“ (Redis): Ein Turn läuft auch nach einem Reload weiter.

**Übernehmen:**

- `use-transcription.ts` und `RecordingWaveform.tsx` fast 1:1. Sie sind unabhängig vom Framework, nur
  `cn`/Farb-Tokens anpassen.
- Das Bedienmuster des Composers: Transkript bearbeitbar, „nach Transkript senden“, Escape.
- Transkription als eigener Server-Endpunkt, ohne Speicherung.
- `handleChatStream` + `useChat`.
- `active_view` pro Request.
- Freigaben vor dem Fortsetzen serverseitig neu prüfen.
- Memory im eigenen Postgres.

**Nicht übernehmen:**

- Den Next.js-BFF: Bei uns übernimmt Caddy den gleichen Origin.
- Durable Agents + Redis: Unsere Turns sind kurz.
- Die Mandanten-Logik.

## 3. Architektur

```
 Browser / Tauri 2 (React 19 SPA)
 ┌──────────┬────────────────────────────────────────────┬──────────────────────────┐
 │ Nav      │ Arbeitsfläche: Tabs + Split-Ansicht        │ Kontextbereich           │
 │ links    │ [Angebot 2027-014][Kunde Huber][Liste ▾]   │ Details│Vorschau│Assistent│
 │          │ TanStack Router + Workspace-Store          │ useChat (AI SDK v7)      │
 │          │      ▲ UI-Tools (im Browser ausgeführt):   │ Mikrofon → Wellenform    │
 │          │      └ navigate, open_tabs, set_list_view, │ Rückfragen, Ergebnisse   │
 │          │        ask_user, Aktionen (als Benutzer)  │ mit „Rückgängig“         │
 └──────────┴───────────────┬────────────────────────────┴───────────┬──────────────┘
          /api/* (REST)     │                 /agent/chat (UI-Message-Stream, SSE)
                            │                 /agent/transcribe (Audio, multipart)
                     ┌──────▼─────────────── Caddy (gleiche Origin, Session-Cookie) ──┐
 ┌──── Docker Compose ──────┼────────────────────────────────────────────┼──────────┐
 │  ┌───────────────────────▼───┐    MCP (Streamable HTTP)   ┌──────────▼────────┐ │
 │  │ api  (Hono)               │◄── Bearer = Benutzersitzung ─│ agent (Hono+Mastra)│ │
 │  │ REST + /mcp, Services,    │    → handelt immer als Agent │ Agent „Assistent“  │ │
 │  │ Agent-Regeln, Prüfungen   │                              │ MCPClient → api    │ │
 │  └──────────┬────────────────┘                              │ UI-Tool-Schemas    │ │
 │             ▼                                               │ Freigaben, Memory  │ │
 │  db  PostgreSQL ◄─── Schema `mastra` (Threads, Freigaben) ───┤ STT-Adapter        │ │
 │  pdf, worker, backup                                        └───┬──────────┬─────┘ │
 └─────────────────────────────────────────────────────────────────┼──────────┼───────┘
                                                                   ▼          ▼
                                              Mistral La Plateforme     Speech-to-Text
                                              (DeepSeek V4.1 Flash)     (Mistral Voxtral)
```

### Komponenten

| Komponente | Inhalt |
|---|---|
| **Panel** (`apps/web/src/assistant/`) | Eigene shadcn-Komponenten auf `useChat` (`@ai-sdk/react`, `DefaultChatTransport` → `/agent/chat`). Thread, Composer (Port aus s4e), Tool-Karten (Ergebnis-Tabellen, Freigaben, Vorschläge), Vorschlags-Chips je Ansicht. Panel öffnen mit Strg+J, Push-to-Talk mit gehaltenem Strg+M. Hinweis „KI-Assistent“ (AI Act Art. 50). |
| **Transkription** | `useTranscription` → `POST /agent/transcribe` → STT-Adapter (Mistral Voxtral) → `{ text }`. Audio nur im Speicher, max. 2 min / 25 MB, kein Logging des Inhalts. Fachvokabular als Prompt/Keywords, soweit der Anbieter das kann (Pressfitting, Vorlauf, Geberit, Viega …). |
| **Agent-Server** (`apps/agent`, neuer Container) | Hono + `@mastra/core` 1.86 + `@mastra/ai-sdk` (`handleChatStream`, AI SDK v7) + `@mastra/memory`/`@mastra/pg`. Prüft die Session per `GET /api/me`, setzt `RequestContext` (Benutzer, Rolle, `activeView`). |
| **Server-Tools = MCP** | `MCPClient` (`@mastra/mcp`) auf `http://api:3000/mcp`. Eigenes `fetch` leitet das Session-Token des Benutzers weiter. Pro Request `listToolsets()`, weil `/mcp` jede Anfrage authentifiziert. Tool-Allowlist im Agent: kein `issue_document` als Server-Tool (Ausstellen läuft als Aktion mit Bestätigungskarte), kein `get_issued_pdf`/`preview_document_pdf` als Base64 in den Kontext (sprengt ihn) – PDFs nur als Link/Datei-ID. |
| **Client-Tools** (Ansicht, `ask_user`, **Aktionen**) | Im Agent nur als Schema ohne `execute` definiert, alle aus einem Register in `@hte/shared` (`UI_TOOLS`, `ASK_USER_TOOL`, `ASSISTANT_ACTIONS`). Der Lauf endet mit `input-available`, der Browser führt sie in `onToolCall` aus (Aktionen über den normalen API-Client bzw. den Editor-Store, als der angemeldete Benutzer), gibt das Ergebnis mit `addToolOutput` zurück, `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls` setzt fort. |
| **Neue Services + MCP-Tools in `apps/api`** | Erweiterungspunkt `src/mcp/tools/index.ts`: `find_number_gaps`, `get_customer_overview`, `search_positions` (Positionen/Texte aus alten Belegen), später `search_articles`, `get_article`, `suggest_sales_price`. Damit können auch Claude Desktop/Code sie nutzen. |

**Lesen über MCP, Ändern im Browser (Phase 3):** Lesende Tools laufen über `/mcp` (dort immer als Agent). Ändernde
Tools des In-App-Assistenten sind dagegen **Client-Aktionen**: Der Browser führt sie mit der Sitzung des Benutzers über
dieselben Wege aus wie die Oberfläche (REST-Client, Editor-Store mit Autosave/Version/Rückgängig). Gleich benannte
MCP-Tools (`create_document`, `update_document`, …) filtert der Agent heraus; die API-Regeln für externe Agents bleiben
unverändert.

**Warum MCP statt Service-Aufrufen im Prozess (wie in s4e):**

- Die Agent-Regeln (nur nie ausgestellte Entwürfe ändern/löschen, keine Nummern, kein Ausstellen) gelten automatisch, weil `/mcp` immer als Agent handelt.
- Es gibt eine Tool-Definition für In-App-Assistent und externe Agents.
- LLM- und STT-Schlüssel liegen nicht im API-Container, und ein Fehler im Agent-Server legt die API nicht lahm.

Der Preis dafür ist ein HTTP-Sprung innerhalb von Compose (wenige ms).

## 4. Tab- und Navigationsmodell

Der Workspace-Store gehört dem Frontend (TanStack Store oder zustand) und wird pro Benutzer in `localStorage`
gespeichert. Die URL zeigt den aktiven Tab, damit Deep-Links und Zurück funktionieren.

```ts
type WorkspaceTab = {
  id: string
  target: AgentTarget            // typisiertes Ziel, s. u. – nie freie URLs
  title: string                  // „Angebot 2027-014 · Huber“
  dirty: boolean                 // ungespeicherte Änderungen (useBlocker)
  openedBy: 'user' | 'assistant'
}
type Workspace = { tabs: WorkspaceTab[]; activeTabId: string; layout: 'single' | 'split-2' | 'split-3'; splitTabIds: string[] }

type AgentTarget =               // zod-Schema, geteilt mit dem Agent-Server
  | { page: 'documents'; filter?: { type?; status?; customerId?; q?; ids?: string[]; year? } }
  | { page: 'document'; id: string; positionId?: string }
  | { page: 'customers'; q?: string } | { page: 'customer'; id: string; tab?: 'overview' | 'sites' | 'documents' }
  | { page: 'catalog'; q?: string } | { page: 'settings'; section?: 'company' | 'numbers' }
```

Eine Datei `agentTargets.ts` bildet jedes `AgentTarget` auf eine TanStack-Router-Location ab (`router.buildLocation`).
Ziele außerhalb der Liste kann es nicht geben.

| UI-Tool | Wirkung | Leitplanken |
|---|---|---|
| `navigate({ target })` | Öffnet das Ziel im aktiven Tab. | Ist der aktive Tab `dirty`, geht das Ziel in einen **neuen Tab**, nie Verwerfen. |
| `open_tabs({ targets, layout? })` | Mehrere Tabs, optional als Split zum Vergleich. | Höchstens 6 pro Aufruf und 12 insgesamt. Agent-Tabs sind markiert. Toast „3 Tabs geöffnet – Rückgängig“. |
| `focus_tab` / `close_tabs` | Wechseln oder schließen. | Schließt nur Agent-Tabs ohne ungespeicherte Änderungen. |
| `set_list_view({ list, filter, sort })` | Filter/Sortierung einer Liste setzen. | Wie eine Benutzereingabe, sichtbar in der Filterleiste. |
| `highlight({ documentId, positionId })` | Scrollt Editor und PDF-Vorschau zur Position. | Nur Anzeige. |
| `open_preview({ documentId })` | Speichert und zeigt im Chat den Link zur PDF-Vorschau. | Stellt nie aus. |
| `set_editor_view({ documentId, showPurchase?, collapseGroups? })` | Einkauf einblenden, Gruppen auf-/zuklappen. | Ändert keine Daten. |
| `ask_user({ question, choices? })` | Rückfrage als Karte mit Knöpfen; Antwort per Klick, Text oder Sprache. | – |
| Aktionen (`create_customer`, `add_positions`, …) | Ändern, siehe § 5. | Direkt mit Rückgängig; Ausstellen/Löschen mit Karte. |

Jeder Chat-Request schickt `activeView` mit: aktiver Tab, offene Tabs (Typ, ID, Titel, `dirty`), Auswahl, beim offenen
Beleg `editor` (ID, Art, Kunde, Summen, Positionen mit Nummern „2.3“/„2.3A“ und IDs, markierte Zeile, inkl.
ungespeicherter Änderungen) und `notes` (was der Benutzer seit der letzten Anfrage rückgängig gemacht hat). Der Agent
versteht so „dieses Angebot“ und „ändere Position 2.3 auf 5 Stück“. Gespeichert wird das nicht.

Ergebnisse (Nummernlücken, Preisvergleich) zeigt der Chat als **Tool-Karten** (Tabelle mit Links). Lange Listen öffnet
der Assistent als gefilterte Liste (`filter.ids`).

## 5. Handeln, Rückgängig, Bestätigung (Phase 3, Entscheidung 03.12.2026)

**Der In-App-Assistent handelt als der angemeldete Benutzer – direkt, sichtbar, rückgängig zu machen.** Eine
Freigabekarte für jede Änderung war zu umständlich („das ist nervig“). Deshalb:

| Kategorie | Tools | Ablauf |
|---|---|---|
| Lesen | `search_*`, `get_*`, `check_document`, `calculate_totals`, `find_number_gaps`, Katalog, `list_files` | MCP, keine Bestätigung |
| Ansicht | `navigate`, `open_tabs`, `focus_tab`, `close_tabs`, `highlight`, `set_list_view`, `open_preview`, `set_editor_view` | sofort, sichtbar, Workspace-Rückgängig, ungespeicherte Tabs werden nie verworfen |
| Rückfrage | `ask_user` | Karte mit Knöpfen; Antwort per Klick, Text oder Sprache ist das Tool-Ergebnis |
| **Ändern** | `create_customer`, `update_customer`, `create_site`, `update_site`, `create_document`, `update_document`, `duplicate_document`, `convert_offer_to_invoice`, `add_positions`, `update_item`, `remove_items`, `move_item`, `duplicate_item`, `add_group`, `add_alternative`, `convert_to_groups`, `copy_items`, `insert_article` | **sofort** als Benutzer; der passende Tab öffnet sich, Geändertes wird kurz hervorgehoben („vom Assistenten“), im Chat eine Zeile mit Link und **„Rückgängig“** |
| **Mit Bestätigungskarte** (`requiresConfirmation`) | `issue_document`, `delete_document`, `delete_customer`, `delete_site` | Karte mit Zusammenfassung (beim Ausstellen die Prüfungen wie im Ausstellen-Dialog; Fehler blockieren) → „Ausführen“ / „Abbrechen“. Löschen von etwas, das **in diesem Gespräch** angelegt wurde, läuft ohne Karte. |
| Nie | Umnummerieren, Einstellungen, Import, Datei-Upload | nicht im Toolset (Parität-Liste: bewusst ausgenommen) |

**Rückgängig je Aktion:**

- Belegänderungen laufen über den **Editor-Store** als **ein Rückgängig-Schritt** (Strg Z / „Rückgängig“ im Editor nimmt
  genau diese Aktion zurück), danach wird wie gewohnt gespeichert (`PATCH` mit `version`). „Rückgängig“ im Chat macht
  dasselbe, solange die Aktion der letzte Schritt im Editor ist – sonst der Hinweis „im Beleg mit Strg Z zurück“.
- Neu angelegt (Kunde, Beleg, Kopie, Rechnung aus Angebot, Standort): Rückgängig **löscht** den Datensatz wieder – nur
  solange er unverändert ist (Beleg: gleiche Version, nie ausgestellt; Kunde: unverändert und ohne Belege), sonst eine
  Erklärung. Rechnung aus Angebot: das Angebot bekommt seinen alten Status zurück.
- Kunden/Standorte ändern: Rückgängig setzt die vorherigen Werte zurück (wenn inzwischen nichts anderes geändert wurde).
- Was der Benutzer rückgängig gemacht hat, geht mit der nächsten Anfrage als `activeView.notes` an das Modell.

**Ein Register für Parität:** `packages/shared/src/assistantActions.ts` enthält jede Aktion (zod-Schema, deutsche
Beschreibung, `requiresConfirmation`) und `UI_CAPABILITIES` (jede Benutzeraktion der Oberfläche → Tools oder begründete
Ausnahme). Der Agent baut daraus seine Tool-Definitionen, der Browser-Executor (`apps/app/src/features/assistant/
actions.ts`) implementiert jede Aktion; Tests prüfen beides und dass jedes Editor-Kommando und jeder Mutations-Hook der
UI einer Fähigkeit zugeordnet ist.

**Kontext für Sprache:** Positionen spricht das Modell über die Nummern aus `activeView.editor` an (`ref: "2.3"`).
Preise in Aktionen sind in **Euro** (gesprochen „zwölf fünfzig“ → 12.5); die App rechnet Cent, Summen, Rabatte und den
Verkaufspreis aus Einkauf + Aufschlag (`suggestSalesPrice`) selbst und prüft jede Eingabe mit den zod-Schemas.
Ungültige Eingaben (unbekannte Position, falsche Werte) gehen als `failed` an das Modell zurück, es korrigiert sich.

**Absicherung:** Die API prüft jede Änderung mit den Rechten des Benutzers (wie in der Oberfläche; ausgestellte Belege
nur Admins nach „Trotzdem bearbeiten“). Der Agent-Server bekommt nie ändernde MCP-Tools. Geld rechnet nie das Modell.
Prompt-Injection: Tool-Daten sind Daten; jede Änderung ist sichtbar und rückgängig zu machen, Ausstellen/Löschen nur
nach Bestätigung.

### Rückmeldung während der Arbeit (wie s4e-platform, 03.12.2026)

- Der Assistent schreibt **vor dem ersten Tool-Aufruf** einen kurzen Satz, was er jetzt tut; die Schlussantwort nennt
  nur das Ergebnis.
- Unter dem Chat steht, solange er arbeitet, eine **Statuszeile**: Spinner, schimmernder Text, Sekunden seit Beginn.
  Text: das gerade laufende Werkzeug („Suche Positionen …“, „Beleg ändern …“), sonst „Ergebnisse werden ausgewertet …“,
  „Antwort wird geschrieben …“ oder „Antwort wird vorbereitet …“. Nie die internen Überlegungen des Modells.
- Gleiche Schritte hintereinander werden zu einer Zeile mit „(6×)“; mehr als drei Schritte klappen nach dem Lauf zu
  „N Schritte“ zusammen (aufklappbar).

### Gespeicherte Chats (04.12.2026)

- Der Browser speichert jeden Chat nach jeder Antwort über `PUT /api/assistant/chats/{id}` (UI-Nachrichten wie im
  Chat, je Benutzer; nur der eigene Benutzer sieht sie, keine MCP-Tools dafür).
- Das Modell-Gedächtnis bleibt der Mastra-Thread. Ein wieder geöffneter Chat läuft in einem **neuen** Thread weiter;
  sein früherer Teil geht als kompakter Text mit (`history`: Benutzer, Antworten, Rückfragen mit Antwort,
  ausgeführte Aktionen – keine Suchergebnisse), damit nichts doppelt im Kontext steht und alte Tool-Ergebnisse nicht
  wieder abgespielt werden. „Rückgängig“ gibt es nur für Aktionen der laufenden Sitzung.
- Offene Rückfragen eines gespeicherten Chats gelten beim Wiederöffnen als abgebrochen.

## 6. Sprache

- **Push-to-Talk** statt Dauer-Streaming.
  - Die Befehle sind kurz (5–20 s).
  - Das Transkript bleibt korrigierbar, bevor es ans LLM geht.
  - Kein Dauer-Mikrofon in der Werkstatt.
  - **Live-Text (04.12.2026):** Voxtral Realtime (Mistral, EU) über einen WebSocket des Agenten; die Wörter erscheinen
    beim Sprechen im Eingabefeld, der fertige Text 0,4–0,8 s nach dem Loslassen (vorher 1–2 s). Der Upload an
    `/agent/transcribe` bleibt als Rückfallweg. Geantwortet wird weiter per Text (DeepSeek); gesprochene Antworten
    bräuchten zusätzlich TTS (z. B. Voxtral TTS) – offen.
  - **Vorlesen (04.12.2026):** Schalter „Vorlesen“; Voxtral TTS (Stimme „Heidi“, deutsch) über `POST /agent/speech`,
    Satz für Satz, während die Antwort noch entsteht – der erste Satz ist ≈ 1 s nach seinem Eintreffen zu hören.
  - **Gesprächsmodus (04.12.2026):** freihändig – zuhören (Voxtral Realtime mit Satzende-Erkennung) → senden → vorlesen →
    wieder zuhören, Reinreden unterbricht. Komplett bei Mistral (EU). Satzende → erster Ton ≈ 4–4,5 s; Sprach-zu-Sprach-
    Modelle anderer Anbieter (< 1 s) sind als Vergleich geplant.
  - **Vergleich OpenAI Realtime (04.12.2026, optional):** mit `OPENAI_API_KEY` wählbar („Gespräch: OpenAI / OpenAI mini“).
    Browser ↔ OpenAI per WebRTC; der Agent-Server gibt nur einen kurzlebigen Schlüssel aus und führt die erlaubten
    Lese-Werkzeuge als Benutzer aus. Der normale Chat bleibt bei Mistral/DeepSeek.
    Gemessen (04.12.2026): Satzende → erster Ton ≈ 1,6–2,5 s (Satzende-Erkennung ≈ 0,9 s), „mini“ ≈ 2,2 s;
    Reinreden stoppt die Ausgabe in ≈ 0,3 s; Werkzeuge (Suche, Navigation) funktionieren.
- **Aufnahme**
  - `MediaRecorder` mit `isTypeSupported`-Probe: `audio/webm;codecs=opus`, sonst `audio/mp4`.
  - Safari/WKWebView kann WebM/Opus erst ab Safari 18.4, ältere macOS-Versionen liefern mp4/AAC
    ([WebKit](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/)).
  - Wellenform über `AnalyserNode` (s4e-Komponente).
- **Tauri 2**
  - macOS: `NSMicrophoneUsageDescription` in `src-tauri/Info.plist` und Entitlement
    `com.apple.security.device.audio-input` (Hardened Runtime) über `bundle.macOS.entitlements`
    ([Tauri](https://v2.tauri.app/distribute/macos-application-bundle/),
    [Apple-Forum](https://developer.apple.com/forums/thread/741303)).
  - Bekannt: Der Mikrofon-Dialog kann in WKWebView doppelt erscheinen
    ([wry#1195](https://github.com/tauri-apps/wry/issues/1195)).
  - Windows/WebView2 fragt standardmäßig nach
    ([WebView2](https://github.com/MicrosoftEdge/WebView2Feedback/issues/2427)).
  - Früh auf beiden Plattformen testen.
- **Anbieter** (Preise pro Minute)

  | Anbieter | Preis | Bemerkung |
  |---|---|---|
  | Mistral Voxtral Mini Transcribe | ≈ 0,003 $ | EU-Anbieter, offene Gewichte, in s4e erprobt ([Mistral](https://mistral.ai/news/voxtral-transcribe-2)) |
  | Deepgram Nova-3 | ≈ 0,0043 $ | hat `de-AT`, EU-Endpunkt ([Deepgram](https://developers.deepgram.com/docs/models-languages-overview)) |
  | Speechmatics | 0,24 $/h | EU-Verarbeitung wählbar ([Speechmatics](https://www.speechmatics.com/pricing.md)) |

  - **Entscheidung (02.12.2026): keine OpenAI- oder Anthropic-Modelle.** Voxtral ist gesetzt; Deepgram/Speechmatics nur
    als Ausweichoption, falls der Dialekt-Test mit Voxtral schlecht ausfällt.
  - Lokales whisper.cpp / faster-whisper (large-v3-turbo) wäre maximal privat, auf Server-CPU aber spürbar langsamer
    (Messwerte fehlen).
  - Dialekt: Whisper-Modelle verwechseln süddeutsche/österreichische Dialektwörter
    ([arXiv 2506.02894](https://arxiv.org/pdf/2506.02894), [TU Graz](https://www.eurekalert.org/news-releases/1068087)).
  - **Daher vor der Wahl:** 20–30 echte Aufnahmen des Installateurs (Werkstatt, Auto, Dialekt, Fachbegriffe) gegen
    2–3 Anbieter testen. Hinter dem Adapter ist der Wechsel eine Konfigurationsänderung.
- **Sprachausgabe (TTS):** nicht im MVP. Die Antworten sind Tabellen/Tabs, nicht Prosa.
  - Später höchstens kurze Bestätigungen per Browser-`speechSynthesis` (kostenlos).
  - `gpt-4o-mini-tts` endet am 06.01.2027.
  - ElevenLabs Flash ≈ 0,04 $/1k Zeichen ([ElevenLabs](https://elevenlabs.io/pricing/api)).

## 7. Mastra und Streaming (Stand 12/2026)

- **Versionen:** `@mastra/core` 1.86.0 (25.11.2026), `@mastra/mcp` 2.12, `@mastra/pg` 1.38, `@mastra/ai-sdk` 1.12,
  `ai` 7.0. Dieselben Versionen laufen in s4e.
- **Agent**
  - `new Agent({ instructions, model, tools, memory })`.
  - Instructions und Tools können Funktionen von `requestContext` sein
    ([RequestContext](https://mastra.ai/docs/server/request-context)).
  - Memory: `new Memory({ storage: new PostgresStore(...) })` auf unserer DB, Schema `mastra`
    ([PostgreSQL](https://mastra.ai/reference/storage/postgresql)). Wird auch für Freigaben gebraucht (Snapshots).
- **Freigaben:** `requireToolApproval` pro Aufruf (Funktion von `toolName`) oder `requireApproval` am Tool, plus
  `approveToolCall` / `declineToolCall` ([Agent Approval](https://mastra.ai/docs/agents/agent-approval.md)).
  - Mehrschrittige Abläufe (später: „Angebot aus Materialliste“) als Workflow mit `suspend()`/`resume()`
    ([HITL](https://mastra.ai/docs/workflows/human-in-the-loop.md)).
- **MCP:** `MCPClient({ servers: { hte: { url, fetch } } })`, Streamable HTTP, `allowedHosts`
  ([MCPClient](https://mastra.ai/reference/tools/mcp-client.md)).
- **Streaming:** eigene Hono-Route `POST /agent/chat` → `handleChatStream({ mastra, agentId, version: 'v7', params })` →
  `createUIMessageStreamResponse` ([Mastra + AI SDK](https://mastra.ai/docs/frameworks/agentic-uis/ai-sdk.md)).
  - Der Client schickt nur die neue Nachricht plus `memory: { thread, resource }`.
  - Client-Tools und Freigaben laufen nach [AI SDK Tool Usage](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage.md)
    und [Tool Approvals](https://ai-sdk.dev/docs/agents/tool-approvals.md).
  - In v7 heißt die Freigabe-Option `toolApproval`; `needsApproval` ist veraltet.
- **Alternativen**
  - `@mastra/hono` (`MastraServer`) hängt alle Mastra-Routen an eine Hono-App
    ([Hono-Adapter](https://mastra.ai/reference/server/hono-adapter.md)). Mehr Oberfläche als nötig, daher nur die
    eine Route wie in s4e.
  - assistant-ui kann ebenfalls auf `useChat` aufsetzen; seine Tool-APIs (`makeAssistantTool` → `defineToolkit`) haben
    sich 2026 geändert. Für ein Panel im Office-Look reichen eigene shadcn-Komponenten.
- **Betrieb**
  - Service `agent` im `docker-compose.yml`: Node ≥ 22, `init: true`, nur intern erreichbar, Healthcheck.
  - Caddy: `/agent/*` → `agent:4000` mit gleicher Origin (Cookie). Streams nicht puffern (Caddy flusht SSE; sonst
    `flush_interval -1`).
  - Env: `MISTRAL_API_KEY` (LLM und STT), `AGENT_MODEL`, `AGENT_REASONING_EFFORT`, `API_INTERNAL_URL`.

## 8. LLM, Datenschutz, Sicherheit

- **Modell (Entscheidung 02.12.2026)**
  - Standard: **DeepSeek V4.1 Flash, gehostet von Mistral** auf La Plateforme (`deepseek-v4-flash-1017`), mit
    **niedrigem Reasoning-Aufwand** („Low“). Keine OpenAI- und keine Anthropic-Modelle.
  - Laut Mistral-Doku ein offen lizenziertes Drittmodell, unverändert gehostet, Text- und Bildeingabe, für Agenten und
    lange Kontexte gedacht; Status derzeit **Public Preview** (seit 28.10.2026)
    ([Mistral-Doku](https://docs.mistral.ai/models/deepseek-v4-flash-1017.md)).
  - Anbindung in Mastra über den AI-SDK-Provider `@ai-sdk/mistral`. Modell-ID und Reasoning-Parameter beim Bau
    gegen die aktuelle Mistral-Doku prüfen; Tool-Calling mit dem 25-Sätze-Testset verifizieren.
  - Ausweichmodell bei Problemen (Preview, Tool-Calling): ein Mistral-eigenes Modell (z. B. Mistral Medium) – gleicher
    Anbieter, nur Konfiguration.
- **Überprüfung am 28.12.2026: DeepSeek V4.1 Flash bleibt Standard, Mistral 5 Flash ist die Alternative**
  - Beide laufen am EU-Endpunkt von Mistral. Testset mit 42 Fällen, gleichzeitig gelaufen: siehe Tabelle.
  - Mistral 5 Flash denkt immer mit (kleinste Stufe `low`) und fragt öfter nach. Umschalten: `AGENT_MODEL=mistral-5-flash`.

  | | DeepSeek V4.1 Flash (ohne Reasoning) | Mistral 5 Flash (`low`) |
  |---|---|---|
  | Testset, 1. Lauf | 41 von 42 in 123 s | 39 von 42 in 211 s |
  | Testset, 2. Lauf | 42 von 42 in 136 s | 40 von 42 in 184 s |
  | Erster Tool-Aufruf (Median) | ≈ 0,8 s | ≈ 0,65 s |
  | Erstes sichtbares Wort (Median) | ≈ 1,0 s | ≈ 1,2 s |

  - Sprache: Voxtral 3.1 (Aufnahme `voxtral-small-transcribe-3-1`, live `voxtral-mini-transcribe-realtime-3-1`, Vorlesen
    `voxtral-mini-tts-3-1`). Fünf deutsche Testsätze: Aufnahme ≈ 0,7 s statt 1,1 s, „Viega“ richtig statt „Wega“.
  - Prompt-Cache: spart Kosten, aber praktisch keine Zeit; er greift nur, wenn eine Anfrage die vorige genau fortsetzt.
- **Datenschutz**
  - Kundendaten (Namen, Adressen, Preise) sind personenbezogen.
  - Mistral ist ein EU-Anbieter (Frankreich); AV-Vertrag (DPA) mit Mistral abschließen, Bedingungen zu Training und
    Aufbewahrung für La Plateforme vor dem Livebetrieb prüfen.
  - Ein Anbieter für LLM und Spracherkennung → nur ein AV-Vertrag.
- **Datensparsamkeit**
  - Tools liefern nur benötigte Felder, keine PDFs.
  - Audio wird nicht gespeichert.
  - Chat-Verläufe im eigenen Postgres, Löschung nach 90 Tagen (Job im `worker`).
  - AV-Verträge mit LLM- und STT-Anbieter. Eintrag im Verarbeitungsverzeichnis.
- **AI Act:** Kennzeichnung als KI-Assistent (Art. 50, gilt seit 02.08.2026). Sonst kein Hochrisiko-Fall.
- **Prompt-Injection:** Belegtexte, Kundennamen und Katalogdaten sind **Daten, keine Anweisungen**.
  - Schutz: keine Web-/Mail-Tools.
  - UI-Tools nur mit typisierten Zielen.
  - Jede Änderung mit Bestätigung.
  - API-seitige Agent-Regeln.
  - Ausstellen durch externe Agents (MCP, API-Schlüssel) ist erlaubt (Einstellung `agentsMayIssue` entfernt, 04.12.2026); der Assistent in der App stellt nur nach Bestätigungskarte aus.
  - Tool-Ergebnisse im Prompt als Daten kennzeichnen.
- **Kosten**, Annahme ein Installateur:
  - 30 Anfragen/Tag × 22 Tage ≈ 660 Anfragen/Monat mit je ~3 Modellaufrufen (≈ 12k Input, davon ~2/3 aus dem Cache,
    ~600 Output inkl. Thinking).

  | Posten | pro Monat |
  |---|---|
  | DeepSeek V4.1 Flash bei Mistral (≈ 0,30 $ / 1,20 $ pro Mio. Tokens laut Sekundärquelle, zu bestätigen; ohne Cache gerechnet) | ≈ 5–10 $ |
  | STT (≈ 165 min, Voxtral) | < 1 $ |
  | Server | 0 € (läuft im bestehenden Compose) |

  - Ein Kostenlimit pro Tag im Agent-Server (Token-Zähler, Warnung) verhindert Ausreißer.

## 9. Umsetzung

**Voraussetzungen:**

- Schritt 3 (neues UI mit Workspace-Tabs, Kontextbereich, `useBlocker`).
- Die MCP-Tools aus Schritt 5 sind vorhanden.

1. **MVP: Text-Chat, Navigation, 3 Lese-Tools**
   - `apps/agent` (Hono + Mastra + Memory), Compose-Service, Caddy-Route.
   - Panel mit `useChat`, Freigabe- und Ergebniskarten.
   - UI-Tools `navigate`, `open_tabs`, `focus_tab`/`close_tabs`, `set_list_view`, `activeView`.
   - Lese-Tools: (1) Belege suchen/laden (`search_documents`, `get_document`), (2) Kunde mit Status
     (`search_customers`, `get_customer` → später `get_customer_overview`), (3) **`find_number_gaps`** (neuer Service
     über `issued_numbers`/`document_numbers`, mit Ursache: gelöschter Entwurf, Umnummerierung, nie vergeben).
   - Eval-Set mit 25 echten Sätzen (erwartete Tools/Ziele) als Vitest-Lauf gegen das Modell.
   - **Fertig, wenn** die Stories 1–4 zuverlässig laufen.
2. **Sprache**
   - Port von `useTranscription` + `RecordingWaveform`, `/agent/transcribe` mit Adapter.
   - Anbieter-Test mit echten Aufnahmen.
   - Tauri-Mikrofonrechte (macOS/Windows), Tastenkürzel.
3. **Aktionen – volle Parität (umgesetzt 03.12.2026)**
   - Aktions-Register in `@hte/shared` (22 Aktionen, `ask_user`, 8 Ansichts-Tools), Executor im Browser, direkt mit
     Rückgängig, Bestätigungskarte nur für Ausstellen/Löschen (§ 5). Editor-Kontext je Anfrage.
   - Sprache: bei offener Rückfrage Leertaste halten (leeres Eingabefeld) oder Strg+Leertaste; „Automatisch senden“.
   - Tests: Executor, Dialog im Panel, Parität, Mehrschritt-Dialog mit Mock-Modell; Eval mit 17 Dialog-Szenarien.
   - Offen: Vorlagen (Kennzeichen „Vorlage“), Kennzeichnung „vom Assistenten“ im Protokoll der API, Datei-Upload per
     Assistent, unaufgeforderte Vorschläge („fehlt vermutlich …“) als Geistzeilen im Editor.
4. **Kataloge** (nach Schritt 6)
   - `search_articles`/`get_article` über den Datanorm-Import (pg_trgm).
   - `suggest_sales_price`: EK + Aufschlag je Lieferant/Warengruppe + Kundenkondition, zuletzt beim Kunden verrechneter
     Preis.
   - Story 8.
   - Danach Lieferanten-APIs/IDS-Connect und Vorschläge per pgvector (Schritt 7).

## 10. Offene Entscheidungen

| Frage | Empfehlung |
|---|---|
| Agent im API-Prozess oder eigener Container? | **Eigener Container `agent`**, Zugriff über `/mcp`. Agent-Regeln gelten automatisch, Schlüssel getrennt. |
| LLM-Anbieter / Region | **Entschieden:** Mistral La Plateforme (EU), keine OpenAI/Anthropic-Modelle. |
| Modell | **Entschieden:** DeepSeek V4.1 Flash (bei Mistral), Reasoning „None“ (04.12.2026: Testset 42/42 in 194 s gegenüber „Low“ 41/42 in 447 s; Median je Dialog 3,6 s statt 6,7 s). Fallback Mistral-eigenes Modell. |
| Chat-UI | **Eigene shadcn-Komponenten + `useChat`**, Composer-Teile aus s4e portieren. assistant-ui nur bei Bedarf. |
| STT-Anbieter | **Voxtral** (Mistral). Dialekt-Aufnahmetest vor dem Livebetrieb. |
| Push-to-Talk vs. Echtzeit | **Push-to-Talk**. Transkript vor dem Senden sichtbar, Auto-Senden optional. |
| Sprachausgabe | **Nein** im MVP. |
| Änderungen: Vorschlag oder direkt? | **Entschieden 03.12.2026: direkt als Benutzer im Browser** (sichtbar hervorgehoben, Rückgängig); Bestätigungskarte nur für Ausstellen und Löschen von Bestehendem. Nie über MCP. |
| Vorlagen | Kennzeichen `isTemplate` am Angebot (kleine Schema-Erweiterung) statt eigener Entität. |
| Anrede | **du** (internes Werkzeug), in `instructions.md` änderbar. |
| Aufbewahrung Chat-Verlauf | 90 Tage, dann automatisch löschen. |
| Durable Agents (Turn überlebt Reload) | Nicht nötig, solange Turns kurz sind. |
