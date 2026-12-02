# Typst-Prototyp für Angebote/Rechnungen

Evaluierung, ob das PDF-Layout mit [Typst](https://typst.app) einfacher wird.
`invoice.typ` liest ein Dokument im App-Format (JSON) und erzeugt das PDF –
Seitenumbrüche, wiederholter Tabellenkopf und „Gruppe bleibt bei erster
Position“ übernimmt Typst, ohne manuelles Höhenmessen wie im pdfmake-Code.

```bash
cd prototypes/typst
typst compile --ignore-system-fonts --font-path ../../apps/web/src/pdf/fonts \
  --input data=sample.json --input company=company.example.json \
  invoice.typ invoice.pdf
```

Status: strukturell vollständig (Kopf, Positionen, Alternativen,
Zusammenfassung, Summen, Fußzeile). Spaltenbreiten, Paddings, Linien,
Schriften und Positionen entsprechen 1:1 dem pdfmake-Layout aus `src/pdf`
(Textpositionen und Linien im Vergleich mit dem pdfmake-PDF deckungsgleich).
Nur die Seitenumbrüche unterscheiden sich: Typst füllt Seiten etwas voller als
die konservative Höhenschätzung von pdfmake.

## Layout v2 (Variante I aus dem Design-Canvas)

`invoice-v2.typ` setzt das neue Layout um: Angebotsdaten oben rechts,
Gruppen mit kleiner Gruppensumme, Übertrag am Seitenende und -anfang,
Alternativen als Zeilen in gestrichelten Kästen (Mehrpreis gegenüber der
rabattierten Position, nicht in der Summe), Positions- und Gesamtrabatt,
Zusammenfassung über die volle Breite und Summenblock.

```bash
cd prototypes/typst
typst compile --ignore-system-fonts --font-path ../../apps/web/src/pdf/fonts \
  --input data=sample-v2.json --input company=company.example.json \
  invoice-v2.typ out/rechnung-v2.pdf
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

Rechnung **ohne Gruppen** (normale Tabelle, Übertrag und Tabellenkopf wie gewohnt, keine Gruppensummen/Zusammenfassung):

```bash
typst compile --ignore-system-fonts --font-path ../../apps/web/src/pdf/fonts \
  --input data=sample-v2-ohne-gruppen.json --input company=company.example.json \
  invoice-v2.typ out/rechnung-v2-ohne-gruppen.pdf
```

## Beide Beispiel-PDFs erzeugen

```bash
./render.sh   # out/rechnung-v2.pdf (mit Gruppen) und out/rechnung-v2-ohne-gruppen.pdf
```
