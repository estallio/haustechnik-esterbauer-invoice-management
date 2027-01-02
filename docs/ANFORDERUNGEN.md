# Anforderungen & Features

Gesammelte Anforderungen (Stand 02.12.2026). Technische Entscheidungen und Roadmap: [MODERNISIERUNG.md](MODERNISIERUNG.md),
Assistent: [AGENT-KONZEPT.md](AGENT-KONZEPT.md).

**Grundsatz: einfach halten.** Die App wird vorerst von **einem Installateur** genutzt. Gebaut wird nur, was jetzt
gebraucht wird; Spezialfälle (Teilrechnungen, Reverse Charge, Mehrbenutzer) erst, wenn sie wirklich vorkommen.
Fast alles bleibt frei bearbeitbar; Probleme werden als **Prüfungen** (Hinweis / Warnung / Fehler) angezeigt statt
blockiert. Fehler verhindern höchstens das Ausstellen, nie das Speichern.

Design-Entwürfe (privat, claude.ai):

- Rechnungslayout: <https://claude.ai/artifact/BycK5XcE5Rwwn3JVDJCEAL> – gewählt: **Variante I**, umgesetzt in
  [`apps/pdf/templates/invoice-v2.typ`](../apps/pdf/templates/invoice-v2.typ)
- App-UI: <https://claude.ai/artifact/TMELn1myXpbsMJT1fCRxkF> – gewählt: **Variante 4 · Übersichtlich**

## 1. Belege (Angebote & Rechnungen)

- Angebote und Rechnungen anlegen, bearbeiten, duplizieren, löschen (endgültig); Rechnung aus Angebot erzeugen
  (auch mehrfach möglich, ohne eigene Teilrechnungslogik).
- Positionen mit Menge, Einheit, Einzelpreis, Gesamt; **Zusatztext** (mehrzeilig) je Position.
- **Gruppen optional**: Belege mit Gruppen (Gruppensummen, Zusammenfassung) oder als einfache Liste ohne Gruppen.
- **Alternativpositionen** je Position: werden angezeigt, zählen nicht zur Summe, mit Mehr-/Minderpreis. Beim
  Umwandeln Angebot → Rechnung wird je Position angegeben, welche Alternative der Kunde gewählt hat; sie ersetzt die
  Position, die Rechnung enthält keine Alternativen.
- **Rabatte** in Prozent: auf den ganzen Beleg (vor USt.) und je Position/Alternative.
- Variabler USt.-Satz (Standard 20 %). Alle Beträge werden in ganzen Cent kaufmännisch gerundet (je Position).
- **Betreff** optional (im PDF „Betreff: …“); **Projektbezeichnung** optional, nur intern.
- **Rechnung ausstellen** (früher „Export“): erzeugt das endgültige PDF, **fixiert** es (gespeichert als Datei) und
  vergibt die Rechnungsnummer aus dem Nummernkreis, falls noch keine gesetzt ist. Eine **PDF-Vorschau** ist jederzeit
  möglich und ist kein Ausstellen.
- **Nummern**: Angebote bekommen die Nummer beim Anlegen, Rechnungen beim Ausstellen. Nummern bleiben bearbeitbar; eine
  Nummer gehört genau einem Beleg. Nummern ausgestellter Rechnungen werden nie neu vergeben; Umnummerieren/Löschen
  ausgestellter Rechnungen nur durch Admins mit Bestätigung (protokolliert).
- **Status** frei setzbar (In Arbeit, Beim Kunden, Wartet auf Zahlung, Bezahlt …); ist eine Rechnung als versendet
  oder bezahlt markiert, aber nicht ausgestellt, gibt es eine Warnung.
- Pflichtangaben für österreichische Rechnungen als Prüfungen: Rechnungsnummer, Rechnungsdatum, UID des Absenders,
  **Leistungsdatum/-zeitraum optional** (Warnung, wenn er fehlt), **UID des Empfängers** bei Unternehmen ab 10.000 €
  brutto (Fehler, wenn sie fehlt; gedruckt ohne „UID:“-Präfix). Kundennummer wird nicht gedruckt.
- Reverse Charge ist technisch vorbereitet, aber ausgeblendet (nur bei Bedarf aktivieren).
- Offen: Autosave mit Versionen; Zahlungserfassung.

## 2. PDF / Rechnungslayout

- Typst-Vorlage (Variante I): Firmenkopf, Belegdaten rechts oben, Tabellenkopf mit runden Ecken auf jeder Seite,
  **Übertrag**, kleine Gruppensummen, Alternativen in gestrichelten Kästen ab der Bezeichnungsspalte, Rabattanzeige,
  Zusammenfassung über volle Breite, Summenblock. Funktioniert mit und ohne Gruppen.
- Die Vorlage rechnet nicht selbst; sie druckt die Cent-Beträge aus der App-Berechnung.
- Nach jeder Vorlagenänderung werden **beide** Beispiel-PDFs (mit/ohne Gruppen) erzeugt und geprüft
  (`apps/pdf/render.sh`).
- Offen: Exo SemiBold/Bold ergänzen; E-Rechnung (PDF/A, ZUGFeRD/XRechnung); Zahlungs-QR-Code (EPC).

## 3. Kunden & Dateien

- Kunden als eigene Datensätze mit automatischer **Kundennummer**, Merkmal „Unternehmen“ + UID, **mehrere Standorte**
  (Baustellen/Adressen) je Kunde; Belege können einen Standort verwenden.
- **Dateien** je Kunde und je Beleg ablegen und verwalten (Anhänge, ausgestellte PDFs). Ausgestellte PDFs bleiben
  zur Aufbewahrung (BAO, 7 Jahre) erhalten, auch wenn der Beleg gelöscht wird.

## 4. Lieferanten, Kataloge & Preise

- Kataloge typischer österreichischer/deutscher Großhändler und Hersteller: **Datanorm**-Import, Lieferanten-APIs,
  Webshops – Planung in eigener Session.
- Artikelsuche mit Artikelnummer, Lieferant und **Einkaufspreis**; Übernahme in den Beleg.
- **Preis je Position, nicht je Kunde:** An der Position, die gerade bearbeitet wird, stehen optional Einkaufspreis
  (EK), Lieferant/Artikelnummer und Aufschlag; daraus wird der Verkaufspreis vorgeschlagen und bleibt frei änderbar
  (z. B. EK 10 € → in dieser Rechnung 15 €, in einer anderen 12 €). Keine Preislisten oder Konditionen pro Kunde
  verwalten. EK und Aufschlag sind intern und werden nicht gedruckt.

## 5. Assistent / Agent

- Modell: **DeepSeek V4.1 Flash, gehostet von Mistral** (Reasoning „None“ – im Test gleich gut, gut doppelt so schnell wie „Low“, Entscheidung 04.12.2026), Spracherkennung Mistral Voxtral – **keine
  OpenAI- oder Anthropic-Modelle**.
- **Agent im Seitenbereich** (auf **Mastra**), mit dem der Installateur **sprechen** kann (Transkription mit
  Aufnahme-Animation, **Live-Text beim Sprechen** über Voxtral Realtime) oder schreibt; Antworten kann er auf Wunsch **vorlesen**
  (Voxtral TTS, deutsche Stimme); im **Gesprächsmodus** spricht man freihändig mit ihm (zuhören → antworten → zuhören). Er schlägt vor, **navigiert** zu Seiten, **öffnet Tabs** (mehrere Kunden/Belege
  zum Vergleich), passt die Ansicht an und führt Aktionen aus – direkt, sichtbar und rückgängig zu machen (Details
  unten).
- Fähigkeiten:
  - fehlende/übersprungene Rechnungsnummern finden
  - Status eines Kunden, offene Rechnungen, Standorte
  - neues Angebot für einen Kunden aus Vorlagen/früheren Angeboten
  - Belege ohne Gruppen in Gruppen umwandeln
  - Positionen, Alternativen und Texte aus anderen Belegen suchen, vorschlagen und übernehmen
  - Produkte in Katalogen suchen, Einkaufspreis beim Anbieter nennen, Verkaufspreis für die aktuelle Position vorschlagen
  - Rabatt auf den ganzen Beleg setzen
  - Entwürfe löschen
- **Volle Parität im In-App-Assistenten (Entscheidung 03.12.2026):** Der Assistent kann alles, was die Oberfläche kann
  (Kunden, Standorte, Belege, Positionen/Gruppen/Alternativen, Texte, Rabatte, Umwandeln, Ausstellen, Dateien,
  Katalogsuche, Ansicht/Tabs). Er arbeitet **im Dialog und Schritt für Schritt**: fragt nach, wenn etwas fehlt
  („Für welchen Kunden?“ → „Für einen neuen“), legt zuerst den Kunden an, zeigt das Ergebnis zur Bestätigung
  („Passt das so?“), dann die Rechnung, und füllt sie danach gemeinsam mit dem Benutzer per Sprache/Text weiter.
  Änderungen führt er **direkt** aus (als der angemeldete Benutzer, gleiche Rechte wie in der Oberfläche) und zeigt
  sie **sofort an Ort und Stelle** im Kunden bzw. Beleg – kurz hervorgehoben. Statt Bestätigungskarten gibt es
  **Rückgängig** (je Aktion ein Schritt). Nur Ausstellen, Löschen bestehender Daten und Umnummerieren brauchen eine
  ausdrückliche Bestätigung. Externe Agents über MCP bleiben eingeschränkt (nur Entwürfe).
- **Chats werden gespeichert (Entscheidung 04.12.2026):** je Benutzer in der Datenbank (mit Backup), nach jeder
  Antwort. Nach dem Neuladen öffnet sich der letzte Chat der letzten 24 Stunden wieder; ältere sind im **Verlauf**
  (öffnen, weiterführen, löschen). Ein wieder geöffneter Chat gibt dem Modell seinen bisherigen Verlauf als Kontext mit.
  Export als JSON Lines (`pnpm --filter @hte/api chats:export`), um daraus zu lernen (Testfälle, Beispiele, Kontext).
  Chats enthalten Kundendaten; sie bleiben im eigenen System und werden mit dem Benutzer gelöscht.
- **Alles, was die UI kann, auch per API und MCP** (eine Service-Schicht). Agents arbeiten mit eigenen API-Schlüsseln
  und eingeschränkten Rechten (nur nie ausgestellte Entwürfe ändern/löschen, keine Nummern; ausstellen dürfen
  sie).

## 6. Oberfläche

- shadcn/ui + Tailwind 4, Layout „Variante 4 · Übersichtlich“: Navigation links, Arbeitsfläche Mitte (mit **Tabs** für
  mehrere Belege/Kunden), Kontextbereich rechts (Details, Live-Vorschau, Assistent), kontextabhängige Befehlsleiste,
  Befehlssuche Strg K.
- Editor mit Drag & Drop (dnd-kit), Katalogsuche direkt in der Zeile, Live-PDF-Vorschau.
- **Keine Pointer-/Hand-Cursor** in der gesamten App.
- Web-App als Hauptplattform, Desktop-App mit **Tauri 2**.

## 7. Plattform & Betrieb

- Login mit **Better Auth** ohne Passwort: 6-stelliger Code per E-Mail, Sitzung ein Jahr ab der letzten Benutzung (Entscheidung
  31.12.2026).
  **Keine Registrierung**: Benutzer werden per Befehl angelegt
  (`pnpm --filter @hte/api user:create`); Rollen Admin/Benutzer.
- **E-Mail** (02.01.2027): ein eigenes Postfach der App für alles – Anmeldecodes, Angebote/Rechnungen an Kunden,
  Datanorm-Mails. Einzustellen in der App; gesendet wird nur das fixierte PDF und immer von einem Menschen.
- Selbst gehosteter **Docker-Compose-Stack**: Web, API (Hono), PostgreSQL, Typst-Renderer, Agent-Server, Backup.
- Regelmäßige Backups. Import der alten Daten (Electron-App v1.x) ist vorbereitet, aber zurückgestellt.
