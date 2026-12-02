# Anforderungen & Features

Gesammelte Anforderungen (Stand 02.12.2026). Technische Entscheidungen und Roadmap: [MODERNISIERUNG.md](MODERNISIERUNG.md).

Design-Entwürfe (privat, claude.ai):

- Rechnungslayout: <https://claude.ai/artifact/BycK5XcE5Rwwn3JVDJCEAL> – gewählt: **Variante I**, umgesetzt in
  [`apps/pdf/templates/invoice-v2.typ`](../apps/pdf/templates/invoice-v2.typ)
- App-UI: <https://claude.ai/artifact/TMELn1myXpbsMJT1fCRxkF> – gewählt: **Variante 4 · Übersichtlich**

## 1. Belege (Angebote & Rechnungen)

- Angebote und Rechnungen anlegen, bearbeiten, duplizieren, löschen; Rechnung aus Angebot erzeugen.
- Positionen mit Menge, Einheit, Einzelpreis, Gesamt; **Zusatztext** (mehrzeilig) je Position.
- **Gruppen optional**: Belege mit Gruppen (Gruppensummen, Zusammenfassung) oder als einfache Liste ohne Gruppen.
- **Alternativpositionen** je Position: werden angezeigt, zählen nicht zur Summe, mit Mehr-/Minderpreis.
  Beim Umwandeln Angebot → Rechnung wird je Position angegeben, welche Alternative der Kunde gewählt hat (oder die
  ursprüngliche Position); die gewählte Alternative ersetzt die Position, die Rechnung enthält keine Alternativen.
- **Rabatte**: auf den ganzen Beleg (vor USt.) und individuell je Position; alle Summen berücksichtigen beide.
- Variabler USt.-Satz (Standard 20 %).
- Pflichtangaben für österreichische Rechnungen: fortlaufende Rechnungsnummer (Nummernkreise), Rechnungsdatum,
  **Leistungsdatum/-zeitraum**, UID des Absenders. **UID des Empfängers** (ohne „UID:“-Präfix unter der Anschrift) nur bei Unternehmen (Kunde als Unternehmen
  markiert), Pflicht ab 10.000 € brutto – fehlt sie, ist das ein Fehler (blockiert den Export). Kundennummer ist keine Pflichtangabe
  (wird nur gedruckt, wenn vorhanden).
- **Reverse Charge** (Übergang der Steuerschuld, § 19 Abs. 1a UStG, Bauleistungen an Unternehmen): Kennzeichen am
  Beleg → USt. 0, UID des Empfängers Pflicht, Hinweis im PDF.
- **Exportierte Rechnungen**: Nummer bleibt dauerhaft verbraucht (nie neu vergeben); Umnummerieren/Löschen nur durch
  Admins mit ausdrücklicher Bestätigung, protokolliert; empfohlen wird Storno/Gutschrift. Das exportierte PDF wird
  gespeichert. Status „Versendet/Bezahlt“ erst nach Export.
- **Betreff** optional, wird im PDF als „Betreff: …“ gedruckt, wenn gesetzt.
- **Projektbezeichnung** optional, nur intern für den Installateur (Suche/Liste), nicht im PDF.
- Status in Klartext (z. B. In Arbeit, Beim Kunden, Wartet auf Zahlung, Bezahlt, überfällig) – offen: Zahlungserfassung
  in der App oder aus der Buchhaltung.
- **Nummern**: Rechnungsnummern werden erst beim **Export** (Abschließen/PDF erzeugen) automatisch aus dem
  Nummernkreis vergeben – Entwürfe haben keine Nummer, gelöschte Entwürfe hinterlassen keine Lücken. Nummern bleiben
  nachträglich bearbeitbar; eine vergebene/geänderte Nummer ist für diesen Beleg reserviert und für andere gesperrt.
- **Teilrechnungen**: Ein Angebot kann mehrfach in Rechnungen umgewandelt werden.
- **Löschen** ist endgültig (kein Papierkorb/Wiederherstellen).
- **Kundennummern** werden automatisch aus einem eigenen Nummernkreis vergeben; sie werden nicht auf die Rechnung
  gedruckt (keine Pflichtangabe).
- **Grundsatz „frei bearbeitbar + Prüfungen“**: Fast alles bleibt frei bearbeitbar; statt zu blockieren gibt es
  **Prüfungen (Checks)** mit Schweregrad Hinweis / Warnung / Fehler (z. B. fehlende Pflichtangaben, Nummernlücken,
  UID bei Firmenkunden über 10.000 €). Fehler verhindern höchstens den Export, nie das Speichern.
- Rabatte vorerst nur in Prozent (je Position/Alternative und auf den ganzen Beleg).
- Offen: PDF nach dem Versenden fixieren; Autosave mit Versionen; Zahlungserfassung.

## 2. PDF / Rechnungslayout

- Typst-Vorlage (Variante I): Firmenkopf, Belegdaten rechts oben, Tabellenkopf mit runden Ecken auf jeder Seite,
  **Übertrag** am Seitenende/-anfang, kleine Gruppensummen, Alternativen in gestrichelten Kästen ab der
  Bezeichnungsspalte, Rabattanzeige („−10 % Rabatt“, „statt …“), Zusammenfassung über volle Breite, Summenblock.
- Funktioniert mit und ohne Gruppen sowie mit alten Belegen ohne Rabattfelder.
- Gleiches Template im Browser (WASM im Worker), in Tauri (Rust) und am Server (API/MCP).
- Offen: Exo SemiBold/Bold ergänzen; E-Rechnung (PDF/A, ZUGFeRD/XRechnung); Zahlungs-QR-Code (EPC).

## 3. Kundenstamm

- Kunden als eigene Datensätze (statt Freitext im Beleg): Adressen/Baustellen, Kontakte, UID (VIES-Prüfung),
  Konditionen, Belegverlauf, Umsatz/offene Posten.
- Übernahme und Dublettenbereinigung aus Altdaten.

## 4. Lieferanten & Kataloge

- Kataloge typischer österreichischer/deutscher Großhändler und Hersteller einbinden: **Datanorm**-Import,
  Lieferanten-APIs, Webshops (Recherche läuft in eigener Session), aktuelle Preise.
- Artikelsuche mit Artikelnummer, Lieferant, Einkaufs-/Verkaufspreis, Aufschlagsregeln; Übernahme in den Beleg.
- Offen: konkrete Lieferanten, Datanorm-Versionen, Aufschlag je Warengruppe oder Lieferant, Kombination mit
  Kundenrabatten.

## 5. Assistent / Agent (LLM)

- **Chat-Assistent** in der Seitenleiste des Editors: Fragen in normaler Sprache, Antworten mit Begründung,
  Übernehmen erst auf Klick (Vorschläge erscheinen gestrichelt im Beleg).
- **Materialsuche**: Agent sucht schnell in Katalogen passende Teile und Artikelnummern
  (z. B. „Material für Heizkörpertausch, 2 Heizkörper 600 × 1000“) und fügt sie als Gruppe ein (später).
- **Vorschläge aus alten Belegen**: fehlende Positionen, übliche Preise, ähnliche Angebote.
- **Alles, was die UI kann, auch per API und MCP** (eine Service-Schicht); Agents dürfen standardmäßig nur Entwürfe
  anlegen.
- Offen: Anrede „Sie“/„du“; Freitext-Fragen ans LLM vs. rein statistische Vorschläge.

## 6. Oberfläche

- shadcn/ui + Tailwind 4, Layout „Variante 4 · Übersichtlich“: Navigation links, Arbeitsfläche Mitte, Kontextbereich
  rechts (Details, Live-Vorschau, Assistent), kontextabhängige Befehlsleiste, Befehlssuche Strg K.
- Editor mit Drag & Drop (dnd-kit), Katalogsuche direkt in der Zeile, Live-PDF-Vorschau mit Markierung der Position.
- **Keine Pointer-/Hand-Cursor** in der gesamten App.
- Web-App als Hauptplattform, Desktop-App mit **Tauri 2**.
- Offen: Fensterrahmen in Tauri, mehrere Belege als Tabs, Löschen mit Rückgängig statt Rückfrage.

## 7. Plattform & Betrieb

- Login mit **Better Auth**: nur der erste Benutzer registriert sich selbst (Admin), weitere per Befehl
  (`pnpm --filter @hte/api user:create`); Rollen Admin/Benutzer. **API-Schlüssel für Agents** (MCP/REST) mit
  eingeschränkten Rechten: nur nie exportierte Entwürfe bearbeiten, keine Nummern, Export nur wenn erlaubt.
- Selbst gehosteter **Docker-Compose-Stack**: Web, API (Hono), PostgreSQL, Typst-Renderer, Worker, Backup.
- Daten zentral am Server; Synchronisation zwischen Browser und Desktop-App über die API; optional Offline-Cache.
- Regelmäßige Backups. Import des alten JSON-Exports (Electron-App v1.x) ist vorbereitet, aber vorerst zurückgestellt.
