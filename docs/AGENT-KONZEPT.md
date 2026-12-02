# Konzept: KI-Assistent in der App

Stand 02.12.2026. Ergänzt [ANFORDERUNGEN.md § 5](ANFORDERUNGEN.md) und [MODERNISIERUNG.md](MODERNISIERUNG.md).
Versionen und Preise wurden am 02.12.2026 geprüft und ändern sich schnell. Vor der Umsetzung erneut prüfen.

## 1. Ziel

Ein Assistent im rechten Kontextbereich („Variante 4 · Übersichtlich“: Details | Vorschau | **Assistent**).
Der Installateur kann ihm schreiben oder ihn **ansprechen**:

- Push-to-Talk mit Wellenform-Animation, das Transkript landet bearbeitbar im Eingabefeld.
- Der Assistent beantwortet Fragen und **steuert die Oberfläche**: Er öffnet Seiten, öffnet mehrere Tabs nebeneinander
  und setzt Filter.
- Er bereitet Änderungen vor. **Jede Änderung bestätigt der Benutzer in der UI.** Agents legen ohnehin nur Entwürfe an
  (Agent-Regeln der API).

### User Stories

| # | „Ich sage …“ | Assistent tut |
|---|---|---|
| 1 | „Zeig mir alle offenen Rechnungen von Huber.“ | Öffnet die Belegliste mit Filter Kunde = Huber, Status ≠ Bezahlt. |
| 2 | „Vergleich die letzten drei Angebote für Badsanierung.“ | Sucht die Angebote und öffnet 3 Tabs in einer geteilten Ansicht. |
| 3 | „Fehlen Rechnungsnummern heuer?“ | Liefert die Lücken im Nummernkreis mit Ursache als Tabelle im Chat, mit Links. |
| 4 | „Wie steht's mit Kunde Maier, welche Baustellen?“ | Zeigt Status, Baustellen, offene Angebote/Posten und öffnet den Kunden-Tab. |
| 5 | „Mach ein Angebot für Gruber wie das von Berger, Heizkörpertausch.“ | Schlägt einen Entwurf aus Vorlage oder Vorbeleg vor → Freigabekarte → Entwurf öffnen. |
| 6 | „Gliedere das Angebot in Gruppen.“ | Schlägt Gruppen vor, gestrichelt im Editor → Übernehmen/Verwerfen. |
| 7 | „Übernimm den Text zur Druckprobe aus dem Angebot 2026-031.“ | Kopiert Positionen/Texte als Vorschlag. |
| 8 | „Material für 2 Heizkörper 600 × 1000.“ *(Phase 4)* | Durchsucht Kataloge: Artikelnr., Einkaufspreis, kundenspezifischer Verkaufspreis (EK 10 € → A 15 €, B 12 €). Fügt sie als Gruppe ein (Vorschlag). |
| 9 | „10 % Rabatt auf das ganze Angebot.“ | Vorschlag `discountPercent = 10` mit neuer Summe (`calculate_totals`). |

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
 │          │      └ navigate, open_tabs, set_list_view, │ Freigabekarten           │
 │          │        highlight, propose_document_changes │                          │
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
                                              Claude (Anthropic API     Speech-to-Text
                                              oder Bedrock EU)          (Voxtral / OpenAI)
```

### Komponenten

| Komponente | Inhalt |
|---|---|
| **Panel** (`apps/web/src/assistant/`) | Eigene shadcn-Komponenten auf `useChat` (`@ai-sdk/react`, `DefaultChatTransport` → `/agent/chat`). Thread, Composer (Port aus s4e), Tool-Karten (Ergebnis-Tabellen, Freigaben, Vorschläge), Vorschlags-Chips je Ansicht. Panel öffnen mit Strg+J, Push-to-Talk mit gehaltenem Strg+M. Hinweis „KI-Assistent“ (AI Act Art. 50). |
| **Transkription** | `useTranscription` → `POST /agent/transcribe` → STT-Adapter (Voxtral Standard, `gpt-transcribe` als Alternative) → `{ text }`. Audio nur im Speicher, max. 2 min / 25 MB, kein Logging des Inhalts. Fachvokabular als Prompt/Keywords, soweit der Anbieter das kann (Pressfitting, Vorlauf, Geberit, Viega …). |
| **Agent-Server** (`apps/agent`, neuer Container) | Hono + `@mastra/core` 1.86 + `@mastra/ai-sdk` (`handleChatStream`, AI SDK v7) + `@mastra/memory`/`@mastra/pg`. Prüft die Session per `GET /api/me`, setzt `RequestContext` (Benutzer, Rolle, `activeView`). |
| **Server-Tools = MCP** | `MCPClient` (`@mastra/mcp`) auf `http://api:3000/mcp`. Eigenes `fetch` leitet das Session-Token des Benutzers weiter. Pro Request `listToolsets()`, weil `/mcp` jede Anfrage authentifiziert. Tool-Allowlist im Agent: kein `issue_document` (solange `agentsMayIssue` aus ist), kein `get_issued_pdf`/`preview_document_pdf` als Base64 in den Kontext (sprengt ihn) – PDFs nur als Link/Datei-ID. |
| **UI-Tools = Client-Tools** | Im Agent nur als Schema ohne `execute` definiert. Der Lauf endet mit `input-available`, der Browser führt sie in `onToolCall` aus, gibt das Ergebnis mit `addToolOutput` zurück, `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls` setzt fort. |
| **Neue Services + MCP-Tools in `apps/api`** | Erweiterungspunkt `src/mcp/tools/index.ts`: `find_number_gaps`, `get_customer_overview`, `search_positions` (Positionen/Texte aus alten Belegen), später `search_articles`, `get_article`, `suggest_sales_price`. Damit können auch Claude Desktop/Code sie nutzen. |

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
  openedBy: 'user' | 'agent'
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
| `propose_document_changes(…)` | Vorschlag im Editor (siehe § 5). | Wird erst durch den Benutzer gespeichert. |
| `ask_user` (Mastra) | Rückfrage mit Auswahl (z. B. „Welcher Huber?“). | – |

Jeder Chat-Request schickt `activeView` mit: aktiver Tab, offene Tabs (Typ, ID, Titel, `dirty`), markierte Position.
Der Agent versteht so „dieses Angebot“. Gespeichert wird das nicht.

Ergebnisse (Nummernlücken, Preisvergleich) zeigt der Chat als **Tool-Karten** (Tabelle mit Links). Lange Listen öffnet
der Assistent als gefilterte Liste (`filter.ids`).

## 5. Bestätigungsmodell

| Kategorie | Tools | Bestätigung |
|---|---|---|
| Lesen | `search_*`, `get_*`, `check_document`, `calculate_totals`, `find_number_gaps`, Katalogsuche | keine |
| Ansicht | `navigate`, `open_tabs`, `set_list_view`, `highlight` | keine. Sichtbar, mit Rückgängig, Schutz ungespeicherter Änderungen. |
| **Änderung am geöffneten Beleg** (Gruppieren, Positionen/Texte kopieren, Rabatt, Material) | `propose_document_changes({ documentId, baseVersion, ops, summary })` | **Vorschau im Editor** (gestrichelt, Summen-Differenz, Live-PDF). [Übernehmen] / [Verwerfen] / einzeln abwählen. Die UI speichert als **Benutzer** per REST (`PATCH` mit `version`). Das Ergebnis (`accepted`/`partial`/`rejected`) geht an den Agent zurück. |
| **Neue Datensätze** | `create_document`, `duplicate_document`, `convert_offer_to_invoice`, `create_customer` | **Freigabekarte im Chat** (Mastra `requireToolApproval` für diese Toolnamen, AI SDK `approval-requested` → `addToolApprovalResponse`). Text wie „Neues Angebot für Gruber aus ‚Heizkörpertausch Berger', 14 Positionen, 4.230,00 € netto“. Danach Tab öffnen. |
| Mit Freigabekarte | Nie ausgestellte Entwürfe löschen (`delete_document`) | Vom Benutzer im Chat bestätigt; die API erlaubt Agents nur Entwürfe ohne Ausstellung. |
| Nie | Ausstellen, ausgestellte Belege löschen, Nummern, Status ≠ Entwurf, Einstellungen | Nicht im Toolset, zusätzlich von der API blockiert (Agent-Regeln, `agentsMayIssue` aus). |

`ops` ist ein kleines, typisiertes Patch-Format auf `items`/Kopf, validiert mit den zod-Schemas aus `@hte/shared`:
`insertItems`, `updateItem`, `moveItems`, `wrapInGroup`, `setDiscount`, `setText`.

Der Vorschlag vermeidet 409-Konflikte mit offenen Bearbeitungen. Er wird gegen `baseVersion` angewandt, und wenn der Beleg
inzwischen geändert wurde, setzt der Editor ihn neu auf.

**Freigaben serverseitig absichern (Muster aus s4e):**

- Vor `resumeStream` prüfen, ob der offene Lauf zu Thread und Benutzer gehört.
- Die API prüft ohnehin jede Änderung.
- Geld rechnet nie das Modell: Summen kommen aus `calculate_totals`, Preise aus `suggest_sales_price` (deterministisch,
  mit Begründung „EK 10,00 € + 50 % Aufschlag Warengruppe X, Kunde A ohne Rabatt“).

## 6. Sprache

- **Push-to-Talk** statt Dauer-Streaming.
  - Die Befehle sind kurz (5–20 s).
  - Das Transkript bleibt korrigierbar, bevor es ans LLM geht.
  - Kein Dauer-Mikrofon in der Werkstatt.
  - Latenz typischerweise ≈ 1–2 s nach dem Loslassen (zu messen). Echtzeit-STT (`gpt-live-transcribe`, Voxtral
    Realtime) erst, wenn das stört.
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
  | OpenAI `gpt-transcribe` | 0,0045 $ | `prompt` + `keywords`, EU-Residency nur nach Freigabe und mit Aufschlag ([Preise](https://developers.openai.com/api/docs/pricing), [Residency](https://developers.openai.com/api/docs/guides/data-residency.md)) |
  | Deepgram Nova-3 | ≈ 0,0043 $ | hat `de-AT`, EU-Endpunkt ([Deepgram](https://developers.deepgram.com/docs/models-languages-overview)) |
  | Speechmatics | 0,24 $/h | EU-Verarbeitung wählbar ([Speechmatics](https://www.speechmatics.com/pricing.md)) |

  - **Achtung:** `whisper-1`, `gpt-4o-transcribe` und `gpt-4o-mini-transcribe` werden am **26.02.2027 abgeschaltet**
    ([OpenAI Deprecations](https://developers.openai.com/api/docs/deprecations)). Nicht neu darauf bauen.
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
  - Env: `ANTHROPIC_API_KEY` bzw. Bedrock-Credentials, `STT_PROVIDER`, `MISTRAL_API_KEY`, `API_INTERNAL_URL`.

## 8. LLM, Datenschutz, Sicherheit

- **Modell**
  - Standard **Claude Sonnet 5.5** (`claude-sonnet-5-5`, 2 $/10 $ pro Mio. Tokens): schnell genug für Sprache/UI,
    gut bei Tool-Nutzung.
  - Für aufwendige Aufgaben (Angebot zusammenstellen, Gruppieren) wahlweise **Claude Opus 5.5**
    (`claude-opus-5-5`, 4 $/20 $).
  - Anbindung über den AI-SDK-Provider (`@ai-sdk/anthropic` bzw. `@ai-sdk/amazon-bedrock`). Effort niedrig/mittel für
    Chat.
  - System-Prompt und Tool-Definitionen stabil halten, damit **Prompt-Caching** greift.
- **Datenschutz**
  - Kundendaten (Namen, Adressen, Preise) sind personenbezogen.
  - Anthropic trainiert nicht mit API-Daten. Es gibt einen DPA (Anthropic als Auftragsverarbeiter)
    ([Commercial Terms](https://www.anthropic.com/legal/commercial-terms),
    [DPA](https://www.anthropic.com/legal/data-processing-addendum)).
  - Aufbewahrung: laut Doku standardmäßig keine bzw. Löschung binnen 30 Tagen, ZDR auf Anfrage
    ([Retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)).
  - Die Anthropic-API bietet **keine EU-Verarbeitung**: `inference_geo` kennt nur `global`/`us`
    ([Data Residency](https://platform.claude.com/docs/en/manage-claude/data-residency)).
  - EU-only geht über **AWS Bedrock** (eu-central-1, Geo-Profil;
    [AWS](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.md)) oder Vertex AI EU
    (Preview).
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
  - Kein Ausstellen durch Agents (nur wenn `agentsMayIssue` aktiviert wird).
  - Tool-Ergebnisse im Prompt als Daten kennzeichnen.
- **Kosten**, Annahme ein Installateur:
  - 30 Anfragen/Tag × 22 Tage ≈ 660 Anfragen/Monat mit je ~3 Modellaufrufen (≈ 12k Input, davon ~2/3 aus dem Cache,
    ~600 Output inkl. Thinking).

  | Posten | pro Monat |
  |---|---|
  | Claude Sonnet 5.5 | ≈ 30 $ (Spanne 20–50 $) |
  | Claude Opus 5.5 durchgehend | ≈ 60 $ |
  | STT (≈ 165 min, Voxtral bzw. `gpt-transcribe`) | < 1 $ |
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
3. **Aktionen**
   - Freigabekarten für `create_document`/`duplicate_document`/`convert_offer_to_invoice`/`create_customer`.
   - `propose_document_changes` mit gestrichelter Vorschau im Editor.
   - Vorlagen (Kennzeichen „Vorlage“ an Angeboten), `search_positions` für Texte/Positionen aus alten Belegen.
   - Stories 5–7 und 9.
   - Kennzeichnung „vom Assistenten vorgeschlagen“ im Protokoll.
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
| LLM-Anbieter / Region | Start mit **Anthropic-API** + DPA. Soll alles in der EU bleiben → **Bedrock eu-central-1** (nur Konfiguration). |
| Modell | **Sonnet 5.5** als Standard, Opus 5.5 testweise für Gruppieren/Angebote. Nach Eval-Ergebnis entscheiden. |
| Chat-UI | **Eigene shadcn-Komponenten + `useChat`**, Composer-Teile aus s4e portieren. assistant-ui nur bei Bedarf. |
| STT-Anbieter | **Voxtral** (EU, günstig, erprobt) als Start. Endgültig nach dem Aufnahmetest. Lokales Whisper nur bei harter Vorgabe. |
| Push-to-Talk vs. Echtzeit | **Push-to-Talk**. Transkript vor dem Senden sichtbar, Auto-Senden optional. |
| Sprachausgabe | **Nein** im MVP. |
| Änderungen: Vorschlag oder direkt per MCP? | **Vorschlag im Editor** für offene Belege, Freigabekarte für neue Entwürfe. |
| Vorlagen | Kennzeichen `isTemplate` am Angebot (kleine Schema-Erweiterung) statt eigener Entität. |
| Anrede | **du** (internes Werkzeug), in `instructions.md` änderbar. |
| Aufbewahrung Chat-Verlauf | 90 Tage, dann automatisch löschen. |
| Durable Agents (Turn überlebt Reload) | Nicht nötig, solange Turns kurz sind. |
