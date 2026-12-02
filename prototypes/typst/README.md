# Typst-Prototyp für Angebote/Rechnungen

Evaluierung, ob das PDF-Layout mit [Typst](https://typst.app) einfacher wird.
`invoice.typ` liest ein Dokument im App-Format (JSON) und erzeugt das PDF –
Seitenumbrüche, wiederholter Tabellenkopf und „Gruppe bleibt bei erster
Position“ übernimmt Typst, ohne manuelles Höhenmessen wie im pdfmake-Code.

```bash
cd prototypes/typst
typst compile --root ../.. --ignore-system-fonts --font-path ../../apps/pdf/templates/fonts \
  --input data=sample.json --input company=../../apps/pdf/templates/company.example.json \
  invoice.typ out/rechnung-typst.pdf
```

> **Das produktive Template liegt in [`apps/pdf/templates/`](../../apps/pdf/templates)** (`invoice-v2.typ`, Assets,
> Schriften, Beispieldaten) und wird vom Render-Service `@hte/pdf` verwendet. Hier bleibt nur `invoice.typ` +
> `sample.json` als Referenz für die pdfmake-Parität; es nutzt Logo/Hintergrund/Schriften aus `apps/pdf/templates`.

Status: strukturell vollständig (Kopf, Positionen, Alternativen,
Zusammenfassung, Summen, Fußzeile). Spaltenbreiten, Paddings, Linien,
Schriften und Positionen entsprechen 1:1 dem pdfmake-Layout aus `src/pdf`
(Textpositionen und Linien im Vergleich mit dem pdfmake-PDF deckungsgleich).
Nur die Seitenumbrüche unterscheiden sich: Typst füllt Seiten etwas voller als
die konservative Höhenschätzung von pdfmake.

## Layout v2 (Variante I aus dem Design-Canvas)

`apps/pdf/templates/invoice-v2.typ` setzt das neue Layout um: Angebotsdaten oben rechts,
Gruppen mit kleiner Gruppensumme, Übertrag am Seitenende und -anfang,
Alternativen als Zeilen in gestrichelten Kästen (Mehrpreis gegenüber der
rabattierten Position, nicht in der Summe), Positions- und Gesamtrabatt,
Zusammenfassung über die volle Breite und Summenblock.

Nach **jeder** Template-Änderung beide Beispiel-PDFs erzeugen und ansehen
(mit Gruppen: 3 Seiten, ohne Gruppen: 4 Seiten):

```bash
apps/pdf/render.sh   # apps/pdf/out/rechnung-v2.pdf und apps/pdf/out/rechnung-v2-ohne-gruppen.pdf
```

Datenformat wie `sample.json`, zusätzlich optional (alte Dokumente ohne diese
Felder funktionieren unverändert):

| Feld | Ebene | Bedeutung |
|---|---|---|
| `discount` | Position / Alternative | Rabatt in Prozent, Standard 0 |
| `discount` | Dokument | Gesamtrabatt in Prozent auf die Summe der Positionen, vor der Umsatzsteuer |
| `validUntil`, `customerId`, `servicePeriod` | Dokument | „Gültig bis“, „Kundennummer“, „Leistungszeitraum“ im Kopf |

Beträge werden je Position auf den Cent gerundet. Der Übertrag wird aus den
tatsächlichen Seitenumbrüchen berechnet (wiederholter Tabellenkopf und -fuß
mit `context`), funktioniert also mit Typsts automatischem Umbruch.

Rechnung **ohne Gruppen** (`apps/pdf/templates/sample-v2-firmenkunde.json`): normale Tabelle, Übertrag und Tabellenkopf wie gewohnt,
keine Gruppensummen/Zusammenfassung.
