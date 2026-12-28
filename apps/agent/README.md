# @hte/agent

KI-Assistent der App (Phase 3 von [`docs/AGENT-KONZEPT.md`](../../docs/AGENT-KONZEPT.md)): Hono + Mastra, Chat-Stream im
AI-SDK-UI-Format, Text und Sprache, Navigation/Tabs, Rückfragen und **volle Parität mit der Oberfläche**: Kunden, Standorte,
Belege, Positionen, Katalog – im Dialog, Schritt für Schritt. Lesen über MCP der API; ändern als **Client-Aktionen**, die der
Browser als angemeldeter Benutzer ausführt (sichtbar hervorgehoben, mit Rückgängig; Ausstellen/Löschen nach Bestätigung). Die
Oberfläche liegt in `apps/app/src/features/assistant/`.

**Modell (Standard):** DeepSeek V4.1 Flash, gehostet von Mistral in der EU (La Plateforme, `deepseek-v4-1-flash-1017`), ohne
Reasoning, über `@ai-sdk/mistral`. Nie OpenAI oder Anthropic im normalen Chat. Umschalten geht mit `AGENT_MODEL=mistral-5-flash`
(dieses Modell kennt kein `none`, der Server nimmt dann `low`). Vergleich und Begründung: `docs/AGENT-KONZEPT.md`, Abschnitt 8.

## Starten

```bash
pnpm dev:local                  # API auf :3300 (siehe apps/app/README.md)
pnpm dev:agent                  # Agent auf :3302 (tsx watch, liest ../../.env)
pnpm dev:app                    # Vite proxyt /agent → :3302 (HTE_AGENT_URL)
pnpm --filter @hte/agent test   # Vitest mit Mock-Modell und Fake-API, kein Schlüssel nötig
```

**Ohne `MISTRAL_API_KEY`** läuft ein skriptgesteuertes Mock-Modell (AI-SDK-`MockLanguageModelV4`, `src/dev-script.ts`): es versteht
nur wenige feste Sätze („Welche Rechnungsnummern fehlen 2026?“, „Öffne Berger und Huber nebeneinander“, „Zeig mir die offenen
Rechnungen von Huber“, „Leg einen neuen Kunden Max Muster an“) und genügt, um Chat → Lese-Tool → UI-Tool → Aktion durchzuklicken. Das Panel zeigt keinen Unterschied, der Server
loggt „test mode“, `GET /agent/info` liefert `mock: true`. Mit `NODE_ENV=production` startet der Server ohne Schlüssel nicht
(Ausnahme `AGENT_ALLOW_MOCK=true`).

**Mit dem echten Modell:** Schlüssel in `.env` im Repo-Root (nie einchecken, nie ausgeben) oder in der Umgebung setzen:

```bash
MISTRAL_API_KEY=…                         # La Plateforme
AGENT_MODEL=deepseek-v4-1-flash-1017      # Standard
AGENT_REASONING_EFFORT=none               # Standard; none | low | high
# MISTRAL_BASE_URL=https://api.eu.mistral.ai/v1   # Standard (EU-Endpunkt); anderer Endpunkt nur hier ändern
pnpm dev:agent
pnpm --filter @hte/agent eval   # 25 Sätze + 17 Dialog-Szenarien gegen das echte Modell (Schlüssel aus Umgebung oder ../../.env)
```

Weitere Umgebung: `AGENT_PORT` (3302), `API_INTERNAL_URL` (`http://localhost:3300`, in Compose `http://api:3000`),
`AGENT_MAX_STEPS` (10), `AGENT_REQUEST_TIMEOUT_MS` (120000, Obergrenze einer Chat-Anfrage; ein hängender Modellaufruf bricht ab), `MISTRAL_TRANSCRIBE_MODEL` (`voxtral-small-transcribe-3-1`), `MISTRAL_REALTIME_MODEL` (`voxtral-mini-transcribe-realtime-3-1`), `MISTRAL_TTS_MODEL` (`voxtral-mini-tts-3-1`), `MISTRAL_TTS_VOICE` (`voice_481`), `OPENAI_API_KEY` (optional, nur Vergleich Gesprächsmodus), `OPENAI_REALTIME_MODEL` (`gpt-realtime-2.1`), `OPENAI_REALTIME_MINI_MODEL` (`gpt-realtime-2.1-mini`), `OPENAI_VOICE` (`marin`), `OPENAI_TRANSCRIBE_MODEL` (`gpt-4o-transcribe`), `AGENT_ALLOWED_ORIGINS` (nur nötig ohne gemeinsame Origin), `AGENT_DATABASE_URL`, `AGENT_TRACE=1` (nur Entwicklung: je Anfrage eine Zeitleiste der Stream-Ereignisse mit Tool-Namen, ohne Inhalte, im Log).

Kosten: Jeder Modellaufruf schreibt `[agent] tokens in … (cache …) out …` ins Log (nur Zahlen). Die Tool-Schemas gehen ohne Grenzen (Längen, Bereiche, Anzahl) an das Modell, im Chat wie im Gesprächsmodus mit OpenAI – geprüft wird weiter mit den vollen Schemas (`src/tool-schema.ts`).

## Spracheingabe (`POST /agent/transcribe`)

Multipart mit dem Feld `audio` (WebM/Ogg/MP4/AAC/MP3/WAV) und optional `duration` (Sekunden, vom Browser gemessen), Anmeldung
wie bei `/agent/chat`. Antwort `{ "text": "…" }`; Fehler `{ error, message }` mit deutscher Meldung: 400 leer/fehlt, 413 über 25 MB
oder über ~2 Minuten, 415 Format, 401 nicht angemeldet, 502 Spracherkennung nicht erreichbar (Text des Anbieters wird weder
weitergegeben noch geloggt). Weitergabe an `MISTRAL_BASE_URL/audio/transcriptions` (EU-Endpunkt), Modell
`MISTRAL_TRANSCRIBE_MODEL` (Standard `voxtral-small-transcribe-3-1`), `language=de`, ohne
`context_bias` (laut Mistral für Englisch optimiert; mit deutschen Fachwörtern kamen teils fremdsprachige Fantasiesätze). **Ohne `MISTRAL_API_KEY`** (Mock) liefert der Endpunkt den
festen Satz „Zeig mir die offenen Rechnungen von Huber“ mit `mock: true`. **Datenschutz:** Die Aufnahme bleibt im Arbeitsspeicher
der Anfrage, wird nicht auf die Platte geschrieben und nicht geloggt. Die Oberfläche beschreibt `apps/app/README.md`.

## Live-Spracheingabe (WebSocket `/agent/transcribe/realtime`)

Der Browser streamt das Mikrofon als Binär-Frames (PCM 16 bit LE, 16 kHz, mono, ≈ 100 ms je Frame) und schickt am Ende
`{"type":"end"}`; zurück kommen `ready`, `delta {text}` (Wort für Wort, beim Sprechen), `done {text}` und `error {message}`
(deutsch, Text des Anbieters wird nie weitergegeben). Anmeldung über das Session-Cookie beim Upgrade (`GET /api/me`), fremde
`Origin` → 403 (Browser schicken Cookies auch bei Cross-Site-WebSockets). Der Agent hält die Verbindung zu Mistral
(`wss://…/v1/audio/transcriptions/realtime`, EU-Endpunkt aus `MISTRAL_BASE_URL`, Modell `MISTRAL_REALTIME_MODEL`) mit
`language=de`, 240 ms Verzögerung und einer kurzen Liste von Marken/Fachwörtern als `context_bias` (`DOMAIN_TERMS` in
`src/realtime.ts`; im Test: „Viega“ statt „Vega“, bei Rauschen kein erfundener Text). Grenzen: 2 Minuten Audio, 64 kB je Frame.
Gemessen (04.12.2026, 8 s Satz): erste Wörter ≈ 0,3–0,5 s hinter der Sprache, fertiger Text 0,4–0,8 s nach dem Ende.
Mit `?turns=1` (Gesprächsmodus) schaltet der Agent Voxtrals Satzende-Erkennung ein (`turn_detection`, `TURN_DETECTION` in
`src/realtime.ts`: mindestens 500 ms Pause, spätestens nach 2,5 s) und reicht `{"type":"turn","event":"start"|"eager_end"|
"resume"|"end"}` an den Browser weiter. Ohne `MISTRAL_API_KEY` liefert der Endpunkt den festen Mock-Satz. Ein Reverse Proxy vor dem Agenten muss für diesen Pfad
WebSocket-Upgrades durchlassen (Vite-Dev-Proxy: `ws: true`).

## Sprachausgabe (`POST /agent/speech`)

`{ "text": "…" }` (1–1000 Zeichen, meist ein Satz) → `audio/mpeg`. Mistral Voxtral TTS (`MISTRAL_TTS_MODEL`, EU-Endpunkt),
Stimme `MISTRAL_TTS_VOICE` – Standard `voice_481` „Heidi“, die einzige deutsche Preset-Stimme (Stand 04.12.2026; andere
Voxtral-3-Stimmen sprechen Deutsch mit Akzent). Die App schickt jeden fertigen Satz, sobald er da ist, und spielt die
Stücke der Reihe nach ab. Gemessen: ≈ 0,8–1,1 s bis zum Audio je Satz, ~8 kB je Sekunde Sprache. Ohne `MISTRAL_API_KEY`
antwortet der Endpunkt mit 204 (die App bleibt still). Text und Audio werden nicht gespeichert oder geloggt.

## Gesprächsmodus mit OpenAI (Vergleich, optional)

Nur mit `OPENAI_API_KEY`; `GET /agent/info` meldet dann `voice.openai: true` und die App bietet „Gespräch: OpenAI / OpenAI
mini“ an. Der Browser spricht per WebRTC direkt mit OpenAI Realtime (Sprache rein, Sprache raus, Reinreden erkennt OpenAI).
Der Server
- `POST /agent/realtime/openai/session` `{ activeView?, variant?: "full" | "mini" }` → `{ clientSecret, expiresAt, model,
  callsUrl }`: kurzlebiger Schlüssel (10 min zum Starten) mit Anweisungen (`instructions.md` + Sprachmodus), Stimme und
  Werkzeugen. Der API-Key bleibt auf dem Server; Fehler von OpenAI werden nicht weitergegeben (502).
- `POST /agent/realtime/tool` `{ name, arguments }` → `{ output }`: führt ein **erlaubtes** Lese-Werkzeug der API (MCP) als
  der angemeldete Benutzer aus; alles andere 422.
Ansichts-Werkzeuge und Aktionen laufen wie im Text-Chat im Browser (gleiches Rückgängig, gleiche Bestätigungskarten);
`ask_user` fehlt – gefragt wird mündlich. Das Modell versteht das Audio selbst; der Text des Gesagten im Chat kommt von einer
parallelen Transkription (`OPENAI_TRANSCRIBE_MODEL`) mit Hinweis auf Gewerk, Marken und die Kundennamen der Firma; nach jeder Antwort hängt der Browser die letzten Worte des Assistenten an (`session.update`), damit kurze Antworten wie „das neueste“ nicht zu einem Kundennamen werden. Ohne Key: 404, die Auswahl erscheint nicht.

## Aufbau

| Datei | Inhalt |
| --- | --- |
| `src/app.ts` | Hono: `POST /agent/chat` (UI-Message-Stream, `handleChatStream` v7), `POST /agent/transcribe`, `GET /agent/info`, `GET /health` |
| `src/transcribe.ts` | Spracheingabe: Prüfung (Format, 25 MB, ~2 min), Aufruf von Mistral Voxtral, Mock-Text ohne Schlüssel |
| `src/auth.ts` | Prüft die Sitzung per `GET /api/me` mit den **weitergereichten** Anmeldedaten (`cookie`, `authorization`, `x-api-key`, sonst nichts) |
| `src/server-tools.ts` | Lese-Tools der API: Tool-Liste einmal je Prozess, Aufrufe mit den Anmeldedaten des Benutzers |
| `src/allowlist.ts` | Erlaubte Server-Tools (nur lesen); gleichnamige MCP-Tools der Client-Aktionen werden verworfen |
| `src/ui-tools.ts`, `packages/shared/src/targets.ts`, `packages/shared/src/assistantActions.ts` | Client-Tools als Schema ohne `execute`: Ansicht (`AppTarget`, nie URLs), `ask_user`, Aktionen (`ASSISTANT_ACTIONS` mit `requiresConfirmation`) und die Parität-Liste `UI_CAPABILITIES` – ein Register für Agent und App |
| `src/assistant.ts` | Mastra-Agent, Speicher, „Aktuelle Ansicht“ im System-Prompt |
| `src/instructions.md` | System-Anweisungen (Deutsch, „du“, Schritt für Schritt, nachfragen statt raten, nichts erfinden, nie selbst Geld rechnen, Preise in Aktionen in Euro, kurz – wird evtl. vorgelesen) |
| `src/scripted-model.ts`, `src/dev-script.ts` | Mock-Modell für Tests und Entwicklung ohne Schlüssel |
| `test/` | Tool-Schleife, Auth-Weiterleitung, Allowlist/Parität, UI-Tools, Dev-Skript, `scenario.test.ts` (Mehrschritt-Dialog mit Mock-Modell: neuer Kunde → Rechnung → Positionen → Menge → Katalog → Rabatt → Ausstellen abgebrochen); `assistant.eval.ts` + `eval-cases.ts` = 25 Sätze + 17 Dialog-Szenarien gegen das echte Modell (Browser simuliert; übersprungen ohne Schlüssel) |

**Ablauf einer Anfrage.** Der Browser schickt `{ threadId, messages: [neue Nachricht], activeView }` mit dem Session-Cookie. Der Server
prüft die Sitzung bei der API, ruft Lese-Tools über `API_INTERNAL_URL/mcp` mit denselben Anmeldedaten auf (die Tool-Liste wird einmal je Prozess geladen und im Hintergrund aufgefrischt, `src/server-tools.ts`; die API
behandelt MCP immer als Agent: nur Entwürfe, keine Nummern, kein Ausstellen), filtert die Tools durch die Allowlist und streamt die
Antwort. Die Allowlist: `search_documents`, `get_document`, `customer_overview`, `find_number_gaps`, `search_items`, `search_articles`,
`get_article`, `search_customers`, `get_customer`, `calculate_totals`, `check_document`, `list_suppliers`, `compare_prices`,
`article_to_position`, `list_customer_sites`, `list_files`, `get_company_settings`, `get_number_ranges`. Ändernde MCP-Tools und PDFs/Dateien
als Base64 erreicht das Modell nie; Änderungen sind Client-Aktionen (siehe unten). Die Agent-Regeln der API für externe Agents bleiben
unverändert.

**Aktionen** (`create_customer`, `update_document`, `add_positions`, `update_item`, `insert_article`, `issue_document`, …, Register in
`@hte/shared`): Der Browser führt sie als Benutzer aus und antwortet mit `{ status: "executed", summary, …IDs }` oder `{ status: "failed",
error }`; Aktionen mit `requiresConfirmation` (Ausstellen, Löschen von Bestehendem) zeigen zuerst eine Karte und können auch `rejected` oder
`change_requested` liefern. Preise gibt das Modell in Euro an, die App rechnet Beträge und Verkaufspreise selbst.

**Client-Tools** (Ansicht, `ask_user`, Aktionen) hat der Server nur als Schema. Der Lauf endet mit `input-available`, der
Browser führt sie über die Workspace-Fassade aus (`openedBy: 'assistant'`), meldet das Ergebnis per `addToolOutput` und
`sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls` setzt fort. Freie URLs gibt es nicht: das Schema ist die
Vereinigung der `AppTarget`-Formen.

**Speicher.** Pro Nutzer und Chat ein Mastra-Thread (`<userId>:<threadId>`, Ressource = Nutzer; die Thread-ID wird serverseitig aus der
geprüften Sitzung gebildet, ein Fremder kann sie nicht erraten). Standard: im Speicher (nach Neustart weg). Mit `AGENT_DATABASE_URL`
(PostgreSQL) legt `@mastra/pg` die Threads im Schema `mastra` ab. Threads, die 90 Tage nicht benutzt wurden, löscht der Server täglich. Es gibt noch keinen Endpunkt, der alte Chats wieder lädt.
