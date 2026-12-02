# @hte/agent

KI-Assistent der App (Phase 1 von [`docs/AGENT-KONZEPT.md`](../../docs/AGENT-KONZEPT.md)): Hono + Mastra, Chat-Stream im
AI-SDK-UI-Format, Text-Chat, Navigation/Tabs, nur lesende Tools. Die Oberfläche liegt in
`apps/app/src/features/assistant/`.

**Modell (feste Vorgabe):** DeepSeek V4.1 Flash, gehostet von Mistral (La Plateforme), Reasoning-Aufwand **low**, über
`@ai-sdk/mistral`. Nie OpenAI oder Anthropic. Modell-ID laut [Mistral-Doku](https://docs.mistral.ai/models/deepseek-v4-flash-1017.md)
`deepseek-v4-1-flash-1017` (die Doku-Seite nennt auch den Kurznamen `v4.1-flash-1017`), Status Public Preview. Der Aufwand geht als
Provider-Option `mistral.reasoningEffort` mit (`none | low | high`; welche Stufen die API annimmt, hängt vom Modell ab).

## Starten

```bash
pnpm dev:local                  # API auf :3300 (siehe apps/app/README.md)
pnpm dev:agent                  # Agent auf :3302 (tsx watch, liest ../../.env)
pnpm dev:app                    # Vite proxyt /agent → :3302 (HTE_AGENT_URL)
pnpm --filter @hte/agent test   # Vitest mit Mock-Modell und Fake-API, kein Schlüssel nötig
```

**Ohne `MISTRAL_API_KEY`** läuft ein skriptgesteuertes Mock-Modell (AI-SDK-`MockLanguageModelV4`, `src/dev-script.ts`): es versteht
nur wenige feste Sätze („Welche Rechnungsnummern fehlen 2026?“, „Öffne Berger und Huber nebeneinander“, „Zeig mir die offenen
Rechnungen von Huber“) und genügt, um Chat → Lese-Tool → UI-Tool durchzuklicken. Das Panel zeigt keinen Unterschied, der Server
loggt „test mode“, `GET /agent/info` liefert `mock: true`. Mit `NODE_ENV=production` startet der Server ohne Schlüssel nicht
(Ausnahme `AGENT_ALLOW_MOCK=true`).

**Mit dem echten Modell:** Schlüssel in `.env` im Repo-Root (nie einchecken, nie ausgeben) oder in der Umgebung setzen:

```bash
MISTRAL_API_KEY=…                         # La Plateforme
AGENT_MODEL=deepseek-v4-1-flash-1017      # Standard
AGENT_REASONING_EFFORT=low                # Standard; none | low | high
# MISTRAL_BASE_URL=https://api.eu.mistral.ai/v1   # Standard (EU-Endpunkt); anderer Endpunkt nur hier ändern
pnpm dev:agent
MISTRAL_API_KEY=… pnpm --filter @hte/agent eval   # 25 deutsche Testsätze gegen das echte Modell
```

Weitere Umgebung: `AGENT_PORT` (3302), `API_INTERNAL_URL` (`http://localhost:3300`, in Compose `http://api:3000`),
`AGENT_MAX_STEPS` (8), `MISTRAL_TRANSCRIBE_MODEL` (`voxtral-mini-latest`), `AGENT_ALLOWED_ORIGINS` (nur nötig ohne gemeinsame Origin), `AGENT_DATABASE_URL`.

## Spracheingabe (`POST /agent/transcribe`)

Multipart mit dem Feld `audio` (WebM/Ogg/MP4/AAC/MP3/WAV) und optional `duration` (Sekunden, vom Browser gemessen), Anmeldung
wie bei `/agent/chat`. Antwort `{ "text": "…" }`; Fehler `{ error, message }` mit deutscher Meldung: 400 leer/fehlt, 413 über 25 MB
oder über ~2 Minuten, 415 Format, 401 nicht angemeldet, 502 Spracherkennung nicht erreichbar (Text des Anbieters wird weder
weitergegeben noch geloggt). Weitergabe an `MISTRAL_BASE_URL/audio/transcriptions` (EU-Endpunkt), Modell
`MISTRAL_TRANSCRIBE_MODEL` (Standard `voxtral-mini-latest`, Voxtral Mini Transcribe 2), `language=de`, dazu `context_bias` mit
Fachwörtern (Pressfitting, Vorlauf, Rücklauf, Geberit, Viega, Wärmepumpe, Pufferspeicher …; Mistral nennt das für Englisch
optimiert, für Deutsch experimentell, in `DOMAIN_TERMS` anpassbar). **Ohne `MISTRAL_API_KEY`** (Mock) liefert der Endpunkt den
festen Satz „Zeig mir die offenen Rechnungen von Huber“ mit `mock: true`. **Datenschutz:** Die Aufnahme bleibt im Arbeitsspeicher
der Anfrage, wird nicht auf die Platte geschrieben und nicht geloggt. Die Oberfläche beschreibt `apps/app/README.md`.

## Aufbau

| Datei | Inhalt |
| --- | --- |
| `src/app.ts` | Hono: `POST /agent/chat` (UI-Message-Stream, `handleChatStream` v7), `POST /agent/transcribe`, `GET /agent/info`, `GET /health` |
| `src/transcribe.ts` | Spracheingabe: Prüfung (Format, 25 MB, ~2 min), Aufruf von Mistral Voxtral, Mock-Text ohne Schlüssel |
| `src/auth.ts` | Prüft die Sitzung per `GET /api/me` mit den **weitergereichten** Anmeldedaten (`cookie`, `authorization`, `x-api-key`, sonst nichts) |
| `src/allowlist.ts` | Erlaubte Server-Tools (nur lesen) |
| `src/ui-tools.ts`, `packages/shared/src/targets.ts` | UI-Tools als Schema ohne `execute`; Ziele = `AppTarget` (zod), geteilt mit der App |
| `src/assistant.ts` | Mastra-Agent, Speicher, „Aktuelle Ansicht“ im System-Prompt |
| `src/instructions.md` | System-Anweisungen (Deutsch, „du“, Tool-Ergebnisse sind Daten, nie selbst Geld rechnen, kurz, Navigation vorschlagen) |
| `src/scripted-model.ts`, `src/dev-script.ts` | Mock-Modell für Tests und Entwicklung ohne Schlüssel |
| `test/` | Tool-Schleife, Auth-Weiterleitung, Allowlist, UI-Tools, Dev-Skript; `assistant.eval.ts` + `eval-cases.ts` = 25 Sätze gegen das echte Modell (übersprungen ohne Schlüssel) |

**Ablauf einer Anfrage.** Der Browser schickt `{ threadId, messages: [neue Nachricht], activeView }` mit dem Session-Cookie. Der Server
prüft die Sitzung bei der API, öffnet pro Anfrage einen `MCPClient` auf `API_INTERNAL_URL/mcp` mit denselben Anmeldedaten (die API
behandelt MCP immer als Agent: nur Entwürfe, keine Nummern, kein Ausstellen), filtert die Tools durch die Allowlist und streamt die
Antwort. Die Allowlist: `search_documents`, `get_document`, `customer_overview`, `find_number_gaps`, `search_items`, `search_articles`,
`get_article`, `search_customers`, `get_customer`, `calculate_totals`, `check_document`, `list_suppliers`, `compare_prices`. Alles andere
(anlegen, ändern, löschen, ausstellen, PDFs/Dateien als Base64) erreicht das Modell nicht, auch wenn die API es anbietet.

**UI-Tools** (`navigate`, `open_tabs`, `focus_tab`, `highlight`) hat der Server nur als Schema. Der Lauf endet mit `input-available`, der
Browser führt sie über die Workspace-Fassade aus (`openedBy: 'assistant'`), meldet das Ergebnis per `addToolOutput` und
`sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls` setzt fort. Freie URLs gibt es nicht: das Schema ist die
Vereinigung der `AppTarget`-Formen.

**Speicher.** Pro Nutzer und Chat ein Mastra-Thread (`<userId>:<threadId>`, Ressource = Nutzer; die Thread-ID wird serverseitig aus der
geprüften Sitzung gebildet, ein Fremder kann sie nicht erraten). Standard: im Speicher (nach Neustart weg). Mit `AGENT_DATABASE_URL`
(PostgreSQL) legt `@mastra/pg` die Threads im Schema `mastra` ab. Es gibt noch keinen Endpunkt, der alte Chats wieder lädt.
