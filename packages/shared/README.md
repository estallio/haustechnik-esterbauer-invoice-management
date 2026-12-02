# @hte/shared

Gemeinsames Domänenpaket für API, MCP-Server, PDF-Dienst und Web-UI: zod-Schemas mit Typen, Berechnungen,
Positions- und Belegnummern, Prüfungen (Checks), Angebot → Rechnung, Import der Altdaten und die Daten für das
Typst-Template.
Rein funktional: keine I/O, keine Datenbank, keine Abhängigkeiten außer `zod`.

```bash
pnpm --filter @hte/shared test
pnpm --filter @hte/shared typecheck
```

## Modell (`schemas.ts`)

- **Beleg** (`DocumentSchema`): diskriminierte Union aus `OfferSchema` (`type: 'OFFER'`) und `InvoiceSchema`
  (`type: 'INVOICE'`). Felder: `id`, `number` (`null` bei Entwürfen), `date`, `servicePeriod`, `validUntil` (nur
  Angebote), `customer`, `subject` (Betreff; im PDF, wenn gesetzt), `projectName` (interne Projektbezeichnung, nur
  Suche/Listen, nicht im PDF), `headline`, `headerText`, `footerText`,
  `vatRate` (Standard 20), `discountPercent` (Belegrabatt, Standard 0), `items`, `status`, `sourceDocumentId`
  (z. B. Angebot einer Rechnung), `createdAt`, `updatedAt`, `exportedAt` (erster Export, vom System gesetzt).
  Löschen ist endgültig – es gibt kein `deletedAt`.
- **Status**: Angebot `DRAFT | SENT | ACCEPTED | REJECTED | INVOICED`, Rechnung `DRAFT | SENT | PAID | CANCELLED`.
  Klartexte in `OFFER_STATUS_LABELS` / `INVOICE_STATUS_LABELS` (z. B. „Beim Kunden“, „Wartet auf Zahlung“).
- **Elemente** (`items`): flache Liste aus Gruppen (`GROUP`) und Positionen (`POSITION`) wie in der alten App –
  eine Gruppe gilt bis zur nächsten. Gruppen sind optional; gibt es welche, soll das erste Element eine Gruppe sein
  (Prüfung `GROUP_NOT_FIRST`, kein Schemafehler). IDs sind innerhalb eines Belegs eindeutig (inkl. Alternativen).
- **Position**: `title`, `text` (Zusatztext, mehrzeilig), `quantity`, `unit`, `unitPriceCents`,
  `discountPercent`, `alternatives`. **Alternativen** haben dieselben Felder (ohne `type`/`alternatives`),
  werden angezeigt, zählen aber nicht zur Summe.
- **Kunde** (`customer`): Momentaufnahme `{ name, address, uid, customerNumber, isBusiness }` – kein Verweis auf einen Kundenstamm.
  `customerNumber` ist die im Belegkopf angezeigte Kundennummer (z. B. `K-0412`); das PDF-Template liest sie als `customerId`.
- **Leistungszeitraum** (`servicePeriod`): `{ kind: 'DATE', date }`, `{ kind: 'RANGE', from, to }` oder
  `{ kind: 'TEXT', text }` (z. B. „KW 16–18/2027“), oder `null`. Strukturiert, damit Rechnungen ein prüfbares
  Leistungsdatum haben können; Freitext bleibt für Fälle wie Kalenderwochen möglich.
- **Einheiten** (`units.ts`): `HOURS, LITRES, PIECES, METERS, UNIT, TOTAL, FLAT_RATE, SET` mit deutschen Texten
  inkl. Einzahl (`unitText('HOURS', 1)` → „Stunde“).
- **Formate**: Kalenderdaten `YYYY-MM-DD`, Zeitstempel ISO 8601 mit Zeitzone. Beträge **in Cent** (Ganzzahl,
  darf negativ sein), Mengen Dezimalzahl mit max. 3, Prozentsätze 0–100 mit max. 2 Nachkommastellen.
  Rabatte (`DiscountPercentSchema`) haben keine Bereichsgrenze – Werte außerhalb 0–100 meldet die Prüfung
  `DISCOUNT_OUT_OF_RANGE`. Die Schemas enthalten keine Transforms und lassen sich mit `z.toJSONSchema` für
  OpenAPI/MCP ausgeben.
- **Neue Belege** (`createEmptyDocument`): Überschrift = Belegart, Standard-Fußtext, 20 % USt.; Angebote mit der
  Standard-Einleitung `DEFAULT_OFFER_HEADER_TEXT` (frei änderbar).

## Berechnung (`calc.ts`)

Exakt mit Ganzzahlen (BigInt) gerechnet, kaufmännisch gerundet (ab ,5 auf, negative Beträge weg von null):

| Schritt         | Rechnung                                                      |
| --------------- | ------------------------------------------------------------- |
| Zeile           | Einzelpreis × Menge × (1 − Positionsrabatt %), **je Position** auf den Cent |
| Gruppensumme    | Summe der Zeilen der Gruppe                                   |
| Positionssumme  | Summe aller Zeilen (ohne Alternativen)                        |
| Belegrabatt     | Positionssumme × Rabatt %, gerundet                           |
| Netto           | Positionssumme − Belegrabatt                                  |
| USt.            | Netto × USt.-Satz %, gerundet                                 |
| Brutto          | Netto + USt.                                                  |
| Alternative     | Mehr-/Minderpreis = Zeile der Alternative − rabattierte Zeile der Position |

Beispiel `sample-v2.json`: 24.359,00 − 5 % (1.217,95) = 23.141,05 netto + 4.628,21 USt. = 27.769,26 brutto.
`calculateDocumentTotals(doc)` liefert alles auf einmal (inkl. Positionsnummern, Gruppensummen, Alternativen).

## Positionsnummern (`positionNumbers.ts`)

Werden abgeleitet, nicht gespeichert: ohne Gruppen „1.“, „2.“ …; mit Gruppen „1.“ für Gruppen und „1.1“, „1.2“ für
Positionen. Alternativen heißen A, B, C …

## Nummernkreise (`numberRanges.ts`)

Je ein Nummernkreis für Angebote, Rechnungen und Kunden (`DEFAULT_NUMBER_RANGES`): Belege `{YYYY}-{SEQ:3}` →
`2027-018`, Kunden `K-{SEQ:4}` → `K-0412`. Bei Belegen legt `assignOn` fest, wann die Nummer vergeben wird:
`create` (beim Anlegen, Standard für Angebote) oder `export` (beim Export, Standard für Rechnungen – Entwürfe haben
keine Nummer). Platzhalter: `{YYYY}`, `{YY}`, `{SEQ}`, `{SEQ:n}` (mind. n Stellen); mit Jahr im Muster beginnt die
Zählung jährlich bei 1. Die nächste Nummer ist die höchste vergebene laufende Nummer des Jahres + 1 – manuell
vergebene höhere Nummern zählen also mit.

Nummern dürfen nachträglich geändert werden. `checkNumberChange(...)` liefert dann Hinweise, blockiert aber nichts
(die Eindeutigkeit sichert die Datenbank): `EMPTY`, `DUPLICATE`, `PATTERN_MISMATCH`, `DIFFERENT_YEAR`, `GAP`,
`OUT_OF_SEQUENCE`, `DATE_ORDER` (kleinere Nummer mit späterem Datum), `PREVIOUS_NUMBER_FREED`. `hasHigherNumber`
sagt, ob eine frei werdende Nummer eine Lücke hinterlässt.

## Angebot → Rechnung (`convert.ts`)

`convertOfferToInvoice(offer, { [positionId]: alternativeId | null })`: Die gewählte Alternative ersetzt ihre
Position (mit eigenem Preis, Text und Rabatt), sonst bleibt die Position. Die Rechnung hat keine Alternativen,
ist ein Entwurf ohne Nummer, bekommt neue IDs, Überschrift „Angebot“ → „Rechnung“ (falls unverändert) und den
Rechnungs-Fußtext der alten App. Belegrabatt, USt., Kunde, Leistungszeitraum werden übernommen.
Ein Angebot kann mehrfach umgewandelt werden (Teilrechnungen); den Angebotsstatus auf `INVOICED` zu setzen und die
Rechnungen eines Angebots aufzulisten ist Sache des Aufrufers (API).

## Altdaten (`legacy.ts`)

`importLegacyDump(dump)` liest den RxDB-Dump der Electron-App (`{ name, schemaHash, docs }`), den Dexie-Export
(`{ format: 'haustechnik-esterbauer-invoices', version: 2, documents }`) oder ein nacktes Array:

- Euro-Floats → Cent, `amount` → `quantity`, Unix-Sekunden → Datum (Wien) bzw. ISO-Zeitstempel,
  fehlendes `tax` → 20 %, Kunde als Freitext-Momentaufnahme, Status `SENT` (mit Nummer) bzw. `DRAFT`.
- Gelöschte Belege (`deletedAt > 0` bzw. `_deleted`) werden immer übersprungen (Löschen ist endgültig).
- Korrekturen werden je Beleg als Hinweis gemeldet: unbekannte Einheit → `UNIT`, Preise mit mehr als 2
  Nachkommastellen, doppelte IDs, Positionen vor der ersten Gruppe (→ neue Gruppe „Allgemein“), geänderte
  Positionsnummern, Abweichung der neu berechneten Nettosumme vom gespeicherten `amount`.
- Ergebnis: `{ format, documents: [{ legacyId, document, warnings }], skipped: [{ index, legacyId, number, reason }] }`.

## Prüfungen (`checks.ts`)

Grundsatz „frei bearbeitbar + Prüfungen“: `runChecks(document, context)` liefert `{ code, severity, message, path? }`
mit `severity` `info` (Hinweis) / `warning` (Warnung) / `error` (Fehler) und deutscher `message`. Speichern scheitert
nie an Prüfungen; `hasErrors(checks)` = Export nicht möglich. `context`: `company` (`null` = fehlt), `numbers`
(`pattern`, `usedNumbers` der anderen Belege, optional `change: { previousNumber }` nach einer Nummernänderung).

| Code                                         | Schweregrad                                              |
| -------------------------------------------- | -------------------------------------------------------- |
| `CUSTOMER_NAME_MISSING`                      | Fehler                                                   |
| `CUSTOMER_ADDRESS_MISSING`                   | Fehler bei Rechnungen über 400 € brutto, sonst Warnung   |
| `RECIPIENT_UID_MISSING`                      | Warnung (Rechnung > 10.000 € brutto an Unternehmen)      |
| `SERVICE_PERIOD_MISSING`                     | Fehler (nur Rechnungen)                                  |
| `NO_POSITIONS`                               | Fehler                                                   |
| `GROUP_NOT_FIRST`                            | Warnung                                                  |
| `EMPTY_GROUP`, `TOTAL_ZERO`                  | Hinweis                                                  |
| `TOTAL_NEGATIVE`, `ALTERNATIVES_ON_INVOICE`  | Warnung                                                  |
| `DISCOUNT_OUT_OF_RANGE` / `DISCOUNT_FULL`    | Fehler (< 0 oder > 100 %) / Warnung (100 %)              |
| `COMPANY_MISSING`, `COMPANY_UID_MISSING`     | Fehler (Firmendaten fehlen / UID des Absenders bei Rechnungen) |
| Nummer (`checkNumberChange`)                 | `DUPLICATE`/`EMPTY` Fehler, sonst Warnung (Rechnung) bzw. Hinweis (Angebot) |
| `NUMBER_FREED`                               | Warnung (Rechnung) bzw. Hinweis (Angebot)                |

Ohne `change` wird die gespeicherte Nummer geprüft (ohne `OUT_OF_SEQUENCE`/`PREVIOUS_NUMBER_FREED`).
`checkDocumentDeletion(document, { pattern, usedNumbers })` meldet beim Löschen die frei werdende Nummer, z. B.
„Rechnungsnummer 2027-018 wird frei – Lücke im Nummernkreis.“

## PDF (`typst.ts`)

`toTypstData(document, company)` liefert `{ data, company }` – genau die beiden Eingaben des Templates
`apps/pdf/templates/invoice-v2.typ` (Format wie `sample-v2.json` / `company.example.json`; auch der Request-Body
des PDF-Dienstes, siehe `TypstInputSchema`). Euro als Zahl, Datum als `TT.MM.JJJJ`, Positionsnummern abgeleitet;
leere optionale Felder und Rabatte von 0 entfallen. Das Template rechnet die Summen selbst – nach denselben Regeln.
