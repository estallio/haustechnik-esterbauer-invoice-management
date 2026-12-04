# @hte/app

Neue Web-Oberfläche nach „Variante 4 · Übersichtlich“ (`docs/design/ui-variante-4`): React 19, Vite 8, TypeScript,
Tailwind CSS 4, shadcn/ui (Radix), TanStack Router + Query, zustand, lucide. Ersetzt später `apps/web`.

Stand **Phase 2**: Anmeldung, App-Rahmen mit Tabs und Kontextbereich, Belegliste, **Beleg-Editor** (siehe unten), Kunden
mit Standorten und Dateien, Artikelsuche mit Übernahme in den Beleg, Einstellungen.

## Starten (ohne Docker)

```bash
pnpm install
pnpm --filter @hte/api seed:dev   # einmalig: Testdaten in apps/api/data/pglite (API dabei NICHT laufen lassen)
pnpm dev:local                    # API auf http://localhost:3300 (PGlite-Datenbank, Migrationen beim Start)
pnpm dev:app                      # Oberfläche auf http://localhost:5173 (Proxy /api, /mcp → API)
```

Anmeldung mit den Testdaten (**nur lokale Entwicklung**, öffentlich bekannte Werte): `dev@example.at` /
`dev-passwort-123` – oder eigene Werte über `HTE_DEV_EMAIL` / `HTE_DEV_PASSWORD` beim `seed:dev`.

- **Dev-Datenbank:** `pnpm --filter @hte/api dev:local` setzt `DATABASE_URL=pglite:./data/pglite` (eingebettetes
  PostgreSQL im Prozess, gleiche Migrationen wie PostgreSQL inkl. `pg_trgm`), Port 3300, ein festes Entwicklungs-Secret
  und `WEB_ORIGIN`/`BETTER_AUTH_URL=http://localhost:5173`. Alles überschreibbar per Umgebung oder `apps/api/.env.local`.
  Mit `NODE_ENV=production` lehnt die API `pglite:` ab.
- **Nur ein Prozess je PGlite-Verzeichnis:** vor `seed:dev` die API stoppen. Neu beginnen: API stoppen,
  `apps/api/data/pglite` und `apps/api/data/files` löschen, `seed:dev` erneut ausführen. `seed:dev` legt Daten nur an,
  wenn es noch keine Kunden gibt (der Benutzer wird immer angelegt, falls er fehlt).
- **Testdaten:** Firmendaten aus `apps/pdf/templates/company.example.json`, 6 Kunden mit Standorten, Angebote und
  Rechnungen aus `sample-v2.json` / `sample-v2-firmenkunde.json` und ein paar kleinere (offen, überfällig, bezahlt,
  Angebot → Rechnung), eine Kundendatei, zwei Lieferanten mit einem kleinen synthetischen Datanorm-Auszug.
- **PDF-Vorschau / Ausstellen:** braucht den PDF-Dienst mit Typst-CLI: `PORT=3301 pnpm --filter @hte/pdf dev`
  (`dev:local` erwartet ihn auf 3301). Läuft er beim `seed:dev`, werden die Testrechnungen echt ausgestellt
  (fixierte PDFs), sonst bekommen sie eine manuelle Nummer.
- **Andere Ports:** `HTE_API_URL` (Proxy-Ziel, Standard `http://localhost:3300`) und `HTE_APP_PORT` (Standard 5173) für
  Vite; bei einem anderen App-Port auch `WEB_ORIGIN`/`BETTER_AUTH_URL` der API anpassen.

## Tests

```bash
pnpm --filter @hte/app test        # Vitest + Testing Library (Workspace-Store, Ziele, Status, Tabs, Login)
pnpm --filter @hte/app typecheck
pnpm --filter @hte/app test:e2e    # Playwright: Rauchtest + Editor (Angebot → Autosave → Vorschau → Rechnung → Ausstellen), Mittelklick, Ziehen
```

`test:e2e` startet eigene Server: PDF-Dienst :3311 (braucht die Typst-CLI), API :3310 mit `data/e2e-pglite`, App :5180.

Für `test:e2e` muss Chromium für Playwright installiert sein (`pnpm --filter @hte/app exec playwright install chromium`).

## Aufbau

| Pfad | Inhalt |
| --- | --- |
| `src/api/client.ts` | `fetch`-Wrapper (Cookie, JSON, `ApiError` mit `{ error, message, issues?, checks? }`, 401 → Login) |
| `src/api/queries.ts` | Query-Keys (`qk`) und Hooks je Ressource; Typen kommen aus den zod-Schemas der API (`@hte/api/schemas`, nur Typen) |
| `src/workspace/targets.ts` | `AppTarget` (zod, Schema in `@hte/shared`, auch vom Agenten genutzt): typisierte Ziele `documents`, `document`, `customers`, `customer`, `catalog`, `settings` ↔ URL |
| `src/workspace/store.ts` | Workspace-Store (zustand, in `localStorage`): Tabs in bis zu zwei Tab-Gruppen, aktive Gruppe/Tab, Rückgängig; Fassade `workspace` für den Assistenten |
| `src/workspace/ui.ts` | UI-Zustand: Kontextbereich, Navigation eingeklappt, Breiten (Navigation, Tab-Gruppen, Kontextbereich, Vorschau) |
| `src/shell/` | Kopfzeile, Tab-Leisten je Gruppe (Ziehen wie im Browser), Navigation, Arbeitsbereich, Kontextbereich, Befehlspalette (Strg/⌘ K), URL-Sync |
| `src/features/` | Belege, Kunden, Artikel, Einstellungen, Login |
| `src/features/editor/` | Beleg-Editor: `model.ts` (reine Element-Operationen), `editorStore.ts` (Entwurf, Rückgängig, Autosave, Konflikte), UI |
| `src/components/ui/` | shadcn/ui-Komponenten, an das Design angepasst |

**Tabs und Navigation.** Listen (Belege, Kunden, Artikel, Einstellungen) liegen im festen ersten Tab; Belege und Kunden
öffnen eigene Tabs (derselbe Beleg nie doppelt, höchstens 12 Tabs). Die URL zeigt den aktiven Tab (Deep-Links,
Zurück).

- **Zwei Tab-Gruppen nebeneinander** (wie Editor-Gruppen in VS Code): jede Seite hat ihre eigene Tab-Leiste. Tab an
  den rechten Rand ziehen (rechte Hälfte der Seite), „Rechts daneben öffnen“ im Kontextmenü oder ▥ öffnet die zweite
  Gruppe; Tabs zwischen den Leisten ziehen oder auf die andere Seite fallen lassen. Schließt man den letzten Tab einer
  Gruppe, werden die Gruppen wieder zusammengeführt. Der Fokus folgt der angeklickten Seite. Der Start-Tab bleibt
  vorne in der linken Gruppe.
- **Tabs ziehen** wie im Browser: die anderen Tabs weichen während des Ziehens animiert aus, erst das Loslassen ändert
  etwas.
- **Mittelklick wie im Browser** (`src/workspace/links.tsx`: `linkHandlers`, `<WorkspaceLink>`, `rowLink`): Mittelklick
  oder Strg/⌘-Klick öffnet Belege, Kunden, Listen und Ansichten in einem neuen Tab im Hintergrund (mit ⇧ im
  Vordergrund), mehrere nacheinander in Klickreihenfolge hinter dem aktuellen Tab; der normale Klick bleibt, wie er
  war. Gilt für Beleg- und Kundenlisten, Belege eines Kunden, Links im Kontextbereich, Navigation und Ansichten,
  Befehlspalette (Strg/⌘ ↵; die Palette bleibt dann offen) und die Schritte des Assistenten. In der Belegliste wählt
  Strg/⌘-Klick weiterhin mehrere Zeilen aus (dort öffnet nur der Mittelklick). Listen gibt es nur im Start-Tab: „im
  Hintergrund“ heißt dort, die Liste wird im Start-Tab gezeigt, ohne zu ihm zu wechseln.
- **Breiten** von Navigation, Tab-Gruppen und Kontextbereich (Details/Assistent und Vorschau getrennt) per Trennlinie
  ziehen (Pfeiltasten mit Fokus, Doppelklick = Standard); gemerkt in `localStorage`. Die Navigation klappt per Knopf
  oder durch Schmalziehen ein – nur durch den Benutzer, nie abhängig vom gezeigten Tab.

Für den Assistenten und zum Ausprobieren in der Entwicklung (`window.__workspace` in der Konsole):

```ts
import { workspace } from '@/workspace/store'

workspace.openTab({ page: 'customer', id, tab: 'sites' })            // openedBy: 'assistant'
workspace.openTabs([{ page: 'document', id: a }, { page: 'document', id: b }], 'split')  // a links, b rechts; Hinweis + Rückgängig
workspace.openTab({ page: 'document', id }, { group: 'other' })      // in der anderen Gruppe (öffnet sie bei Bedarf)
workspace.split([tabA, tabB]); workspace.split(null)                  // zwei offene Tabs nebeneinander / zusammenführen
workspace.navigate({ page: 'documents', filter: { view: 'open-invoices', q: 'huber' } })
workspace.focusTab(tabId); workspace.closeTabs(ids)                    // schließt nur saubere Assistenten-Tabs
// Ziele werden mit AppTargetSchema geprüft (ungültig → ZodError); „Rückgängig“ im Hinweis schließt nur die vom
// Assistenten geöffneten (sauberen) Tabs und stellt aktiven Tab/Layout wieder her
workspace.activeView()                                                 // aktiver Tab, Tabs (mit groupId), groups, activeGroupId, Layout
```

**Assistent (Kontextbereich → „Assistent“, Kopfzeile → „Assistent“).** `src/features/assistant/`: Chat mit `useChat` (`Chat`-Instanz je
Benutzer außerhalb von React, damit ein Tabwechsel nichts verliert), Streaming, kompakte Werkzeug-Anzeige („Suche Belege …“), Vorschlags-Chips
je Ansicht, Composer (Enter sendet, Umschalt+Enter Zeilenumbruch, Mikrofon für Spracheingabe, siehe unten), Kennzeichnung „KI-Assistent“. Jede
Anfrage enthält die aktuelle Ansicht (`activeView`: aktiver Tab, offene Tabs, Auswahl, beim offenen Beleg `editor` mit Positionen, Nummern und
IDs, dazu `notes` über Rückgängig-Aktionen; wird nicht gespeichert). Die Ansichts-Tools (`navigate`, `open_tabs`, `focus_tab`, `close_tabs`,
`highlight`, `set_list_view`, `open_preview`, `set_editor_view`) laufen im Browser über die `workspace`-Fassade (`uiTools.ts`, Schemas aus
`@hte/shared`). Dev: `pnpm dev:agent` (Proxy `/agent` → `HTE_AGENT_URL`, Standard `http://localhost:3302`), Details in
[`apps/agent/README.md`](../agent/README.md).

**Der Assistent handelt als Benutzer (Phase 3).** Er kann alles, was die Oberfläche kann (Register `ASSISTANT_ACTIONS` in `@hte/shared`,
Parität-Liste `UI_CAPABILITIES`), und arbeitet im Dialog: Rückfragen (`ask_user`) erscheinen als Karte mit Knöpfen, beantwortet wird per
Klick, Text oder Sprache. Aktionen führt der Browser **direkt** aus – mit der Sitzung des Benutzers, über den normalen API-Client bzw. den
Editor-Store (`actions.ts`, reine Belegänderungen in `editorActions.ts`): der passende Tab öffnet sich, Geändertes wird ein paar Sekunden
hervorgehoben („vom Assistenten“, `flash.ts`, Attribut `data-flash`), im Chat steht eine Zeile mit „Anzeigen“ und **„Rückgängig“**.
Belegänderungen sind je Aktion ein Rückgängig-Schritt im Editor (Strg Z), danach Autosave mit `version`. Rückgängig im Chat löscht neu
Angelegtes wieder (nur solange unverändert) bzw. setzt geänderte Kundendaten zurück. **Bestätigungskarte** nur für Rechnung ausstellen
(mit den Prüfungen wie im Ausstellen-Dialog) und Löschen von Belegen/Kunden/Standorten, die es vor dem Gespräch schon gab. Zustand der
offenen Rückfragen/Aktionen: `pending.ts`; Karten: `Cards.tsx`. Während eine Rückfrage offen ist, nimmt das Eingabefeld den Fokus und
**Leertaste halten** (leeres Feld) spricht die Antwort; getippter Text beantwortet die offene Frage, statt eine neue Nachricht zu sein.
Tests: `actions.test.ts` (jede Aktionsart, Rückgängig, Bestätigung, Fehler), `dialog.test.tsx` (Rückfrage → Aktion im Panel),
`parity.test.ts` (jedes Editor-Kommando und jeder Mutations-Hook ist einer Fähigkeit zugeordnet, jede Aktion implementiert).

**Spracheingabe.** Mikrofon-Knopf im Composer: Klick startet die Aufnahme (Wellenform und Zeit laufen), erneuter Klick auf den
Haken oder Enter beendet sie, Esc bricht ab. **Live-Text:** Wo der Browser es kann (AudioWorklet + WebSocket), erscheinen die
Wörter schon beim Sprechen grau im Eingabefeld (Voxtral Realtime über `/agent/transcribe/realtime`); ≈ 0,5–1 s nach dem Beenden steht
der fertige Text da. Fällt die Live-Verbindung aus, geht die Aufnahme wie bisher an `POST /agent/transcribe` („Transkribiere …“).
Danach steht der Text **im Eingabefeld** und kann korrigiert werden; gesendet wird erst mit Enter. Wer „Automatisch senden“ unter dem Feld einschaltet (Standard: aus, wird im Browser
gemerkt), schickt den Text sofort nach der Transkription ab. Alternativ **Strg+Leertaste halten** zum Sprechen, Loslassen beendet; bei
einer offenen Rückfrage des Assistenten genügt **Leertaste halten** im leeren Eingabefeld.
Maximal 2 Minuten je Aufnahme (danach stoppt sie von selbst), Server-Limit 25 MB. Aufnahmeformat: WebM/Opus, sonst MP4/AAC
(Safari/WKWebView, per `isTypeSupported` geprüft). Ohne Mikrofon-Freigabe erscheint ein deutscher Hinweis. Code:
`use-transcription.ts` (MediaRecorder, `AnalyserNode`), `realtime.ts` (Worklet → PCM 16 kHz, WebSocket), `RecordingWaveform.tsx`
(Canvas), `transcribe.ts` (`POST /agent/transcribe`).

**Vorlesen.** Schalter „Vorlesen“ unter dem Eingabefeld (Standard aus, im Browser gemerkt): neue Antworten des Assistenten
und seine Rückfragen werden **Satz für Satz** vorgelesen, schon während er noch schreibt (`speech.ts`: Markdown → gesprochener
Text, fertige Sätze → `POST /agent/speech`, Wiedergabe der Reihe nach über Web Audio). Hat die Antwort direkt vor der Rückfrage-Karte schon gefragt, wird die Karte nicht noch einmal vorgelesen. Ältere Nachrichten und wieder geöffnete
Chats werden nicht vorgelesen. Sprechen, Senden, „Neuer Chat“ oder „Stopp“ (Leiste „Liest vor …“) beenden das Vorlesen.

**Gespräch (freihändig).** Knopf mit der Welle neben dem Mikrofon: das Mikrofon bleibt offen (Echo-Unterdrückung an), die
Wörter erscheinen live, Voxtral erkennt das Ende eines Satzes (semantische Pausenerkennung, ≥ 0,5 s Pause) und der Text geht
von selbst ab; die Antwort wird vorgelesen, danach hört er wieder zu. **Reinreden unterbricht** das Vorlesen (mindestens zwei
Wörter, die nicht aus der Vorlese-Stimme stammen; das Echo der eigenen Stimme wird herausgefiltert). Braucht das Modell länger
als 2,5 s, sagt er „Einen Moment.“. Ende: Knopf ×, Esc, „Gespräch beenden“ / „Ende“ / „Danke, das war’s“, oder 30 s lang
nichts gesagt. Gemessen (04.12.2026): Satzende → erster Ton ≈ 4–4,5 s (≈ 2,3 s Satzende-Erkennung, ≈ 2 s Modell + Stimme),
bei langsamer Modellantwort mehr. Code: `conversation.ts` (Ablauf), `realtime.ts` (`MicCapture`, `?turns=1`).
**Vergleich OpenAI:** hat der Agent-Server einen `OPENAI_API_KEY`, erscheint unten „Gespräch: Mistral / OpenAI / OpenAI mini“
(je Browser gespeichert). Mit OpenAI läuft das Gespräch per WebRTC direkt mit OpenAI Realtime (Sprache zu Sprache); Text,
Schritte und Aktionen landen genauso im Chat (`openaiConversation.ts`, `voiceProvider.ts`). Ende: ×, Esc oder 45 s Stille.
**Datenschutz:** Die Aufnahme liegt nur im Arbeitsspeicher, wird nicht gespeichert und geht über den Agent-Server an Mistral
(Voxtral, EU-Endpunkt); nur der Text bleibt. **Tauri:** macOS braucht `NSMicrophoneUsageDescription` in der `Info.plist` und das
Entitlement `com.apple.security.device.audio-input`, Windows/WebView2 fragt von selbst (siehe `docs/AGENT-KONZEPT.md`, Abschnitt
Sprache). Echtes Mikrofon testen: `pnpm dev:agent` mit `MISTRAL_API_KEY` in `.env`, App öffnen, Assistent → Mikrofon (im Browser
nur über `localhost` oder HTTPS erlaubt). Tests mit gemocktem `MediaRecorder`: `Composer.test.tsx`.

**Editor (Beleg-Tab).** Alles wird direkt in der Zeile bearbeitet (U-Editor): Kopf (Kunde mit Suche und „Neuen Kunden
anlegen“, Standort, Betreff, Datum, Gültig bis, Leistungszeitraum als Datum, „von – bis“ oder Text; unter „Weitere
Angaben“ Projekt, Überschrift, USt., Nummer), Einleitung/Schlusstext, Gruppen (zuklappbar, Gruppensumme), Positionen mit
Zusatztext, Alternativen (gestrichelt, Mehr-/Minderpreis, nicht in der Summe), Rabatte je Position und auf den Beleg,
Summenleiste. Drag & Drop mit dnd-kit (Positionen auch zwischen Gruppen, Gruppen als Block, Alternativen innerhalb ihrer
Position; Zeilen bleiben stehen und werden erst nach dem Loslassen neu nummeriert; eine Linie – ein Overlay, das nie
das Layout ändert – zeigt die Lücke, in der die Zeile landet: über der Mitte einer Zeile = davor, mit 6 px Totzone um
die Mitte, damit die Linie bei ruhiger Hand nicht hin und her springt (`dropSlots.ts`, einmal je Frame in
`useLineDrag.ts`, dort auch das weiche Auto-Scrollen am Rand; Drücken des Griffs wählt die Zeile nicht aus, damit sich
keine Zeile aufklappt), Einfügelinie „+“, Kontextmenü, Strg ↵ (neue Position), Alt ↑/↓ (verschieben), Strg Z / Strg ⇧ Z, Strg S.
Ohne Gruppen ist der Beleg eine einfache Liste („In Gruppen umwandeln“ = `groupItems`).

- **Speichern:** automatisch 1,5 s nach der letzten Änderung (oder Strg S) per `PATCH` mit `version`. Der Editorzustand
  liegt außerhalb von React (je Beleg ein Controller), Tabwechsel verlieren nichts; der Tab zeigt „ungespeichert“. Beim
  **Schließen** wird erst gespeichert (abgewartet); scheitert das (offline, Sitzung abgelaufen, Konflikt), bleibt der Tab
  offen – Hinweis mit „Erneut versuchen“ / „Verwerfen“. Wird ein Tab während des Speicherns wieder geöffnet, ist es
  derselbe Editor. Nach erneuter Anmeldung (gleicher Benutzer) wird Fehlgeschlagenes automatisch gespeichert. Eine neuere
  Fassung von woanders wird nur ohne lokale Änderungen übernommen; sonst meldet das Speichern 409 (Version veraltet) →
  Dialog „Neu laden“ / „Überschreiben“ (meine geänderten Felder über die neuere Fassung); Umnummerieren ausgestellter
  Rechnungen → Bestätigungsdialog (nur Admins).
- **Prüfungen** laufen live (`runChecks` auf dem Entwurf, verzögert per `useDeferredValue`; Nummernprüfungen vom letzten
  Speichern), markieren Feld/Zeile über `path` und springen per Klick im Kontextbereich dorthin.
- **Zahlenfelder** übernehmen jede gültige Eingabe sofort; Rückgängig mit Fokus im Feld zeigt den wiederhergestellten
  Wert; ungültige Eingaben (`1e3`, negativer Rabatt) werden beim Verlassen verworfen und gemeldet.
- **Leistung:** Zeilen sind memoisiert und bekommen ihren Teil der Live-Werte als Props (Kontext geteilt in stabilen
  Controller `useEditor()` und Live-Werte `useEditorLive()`); bei 100 Positionen ≈ 1 Frame je Tastendruck.
- **Einkauf (intern):** „Einkauf“ blendet EK, Lieferant/Artikelnummer und Aufschlag ein; Vorschlag per
  `suggestSalesPrice`, „Übernehmen“ setzt den Einzelpreis; Verkauf unter Einkauf = Warnung `BELOW_PURCHASE_PRICE`.
- **Katalogsuche in der Zeile:** In einer neuen Zeile (ohne Preis) sucht die Bezeichnung gleichzeitig in den Katalogen
  und eigenen Belegen (↑↓, ↵, Alt ↵ = als Alternative zur Position darüber, Esc = Freitext). Katalogartikel werden mit
  `catalogPosition` übernommen: EK + 45 % Aufschlag (`DEFAULT_MARKUP_PERCENT`), ohne EK der Listenpreis. „In Beleg
  übernehmen“ auf der Artikelseite fügt in den zuletzt benutzten Beleg-Tab ein.
- **Vorschau** (Kontextbereich): `GET …/preview.pdf` nach jedem Speichern (entprellt) im PDF-Viewer des Browsers, mit
  Hinweis, wenn der PDF-Dienst nicht erreichbar ist. **Ausstellen** (Rechnungen): speichert, zeigt die Prüfungen
  (Fehler blockieren), stellt aus und zeigt Nummer und fixiertes PDF. Ausgestellte Belege sind danach nur lesbar;
  Admins können sie nach einem Hinweis „trotzdem bearbeiten“. **Angebot → Rechnung:** Dialog mit Auswahl der Alternative
  je Position. **Dateien** des Belegs (hochladen, öffnen, löschen) in „Details“.
- Seiten werden bei Bedarf geladen (`React.lazy` je Seite, Login per `lazyRouteComponent`); der Editor mit dnd-kit ist
  ein eigener Chunk.

**Regeln.** Keine Pointer-/Hand-Cursor (Regel in `src/styles.css`: Basis-Layer setzt den Pfeil, `cursor-pointer`-Klassen,
Inline-Styles und Bibliotheks-CSS werden überschrieben; `text`, `not-allowed`, `grab` bleiben erlaubt). Geldbeträge, Summen, Daten, Einheiten und Positionsnummern kommen aus
`@hte/shared` – die App rechnet nichts selbst (Ausnahme: Summe der markierten Belege = Addition von Cent-Beträgen).
