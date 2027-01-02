# Lieferanten-Integration: Kataloge, Preise, Webshops

Stand: 02.12.2026 · Detailplan zu **Schritt 6 – Kataloge** in [MODERNISIERUNG.md](MODERNISIERUNG.md)

## 1. Ziel

Die App soll den Arbeitsablauf des Installateurs übernehmen:

> Produkt überlegen → schauen, was es gibt → Preise bei den Händlern vergleichen → Preis ins Angebot übernehmen

Bisher passiert das in mehreren Webshops und Katalogen. Künftig läuft es in **einer Suche im Editor**. Pro Position
zeigt die App den **günstigsten Händler** an. Den Preis setzt der Installateur selbst: Listenpreis, mit Rabatt oder
ein eigener Wert. Später soll auch der Agent im Chat diese Schritte übernehmen.

## 2. Entscheidungen

| Thema | Entscheidung |
|---|---|
| Händler | GC Wagner, Holter, IMPEX, Sanitär Heinze, Weinmann & Schanz, Nöbauer; Hersteller Hargassner, KNV/NIBE, Buderus; Nöbauer zurückgestellt (Liste und Bezugswege in [lieferanten.md](lieferanten.md); SHT gestrichen, 11.12.2026) |
| Datenbasis | **Datanorm-Dateien und Rabattgruppen der Händler.** Liegen für die Altsoftware bereits vor |
| Händlervergleich | Pro Position wird der günstigste Händler angezeigt. **Kein** Bewertungsmodell für die Zuordnung, **keine** Bestelloptimierung (MILP/OR-Tools) |
| Katalogpreise | Werden **nicht** verändert. Preise werden nur in der Angebots- bzw. Rechnungsposition angepasst |
| Preislogik | Individuell pro Position, ohne festen Aufschlag. Möglich sind Listenpreis, unsichtbarer Rabatt, sichtbarer Rabatt und eigener Preis (siehe Abschnitt 6) |
| Live-Preise | Ein Webshop-Adapter pro Händler mit dem Login des Installateurs. **Kein Chrome**: Login über HTTP, Daten von den JSON-Endpunkten des Shops. Wird ein Shop umgebaut, zeigt die App einen Fehler |
| Katalog-Scraping | **Nein.** Der Shop wird nur pro Suche oder Position abgefragt, nicht vollständig ausgelesen |
| Automatischer Abruf (11.12.2026) | **Täglicher Lauf** für alle Lieferanten: öffentliche Downloads (HTTP), ein eigenes **Datanorm-Postfach per IMAP** und **Portal-Adapter mit Login**, wo die Dateien nur im Kundenbereich liegen. Zugangsdaten verschlüsselt in der Datenbank; dieselben Zugänge dienen später der Live-Suche (Abschnitt 5.5) |
| IDS-Connect / Open Masterdata | **Vorerst nicht** (11.12.2026): bräuchten ITEK-Spezifikation bzw. eine Client-ID der Software. Angeboten von Heinze (OMD), W&S und GC (IDS) |
| Software | Keine Handwerker-Komplettsoftware, kein SaaS, keine kostenpflichtigen Vermittler wie SHK-Connect |

## 3. Händler und Zugänge

Arbeitsliste je Lieferant (Bezugsweg, Portal-Prüfung, Automatik): [lieferanten.md](lieferanten.md).

| Händler | Datanorm | Was öffentlich bekannt ist |
|---|---|---|
| **IMPEX** (Steyr) | Öffentlich unter [impex.at/downloads](https://www.impex.at/downloads/): Vollstand und Änderungen als ZIP, ohne Login | Keine Angaben zu weiteren Schnittstellen |
| **Holter** (Wels) | Liegt dem User vor | Bestellsystem HOLTER Online. In AGB (04/2026) und Nutzungsbedingungen (2018) steht kein Verbot automatischer Zugriffe |
| **GC-Gruppe** | Liegt dem User vor. Laut GC Datanorm 4.0 | [gc-gruppe.de/schnittstellen](https://www.gc-gruppe.de/schnittstellen) nennt zusätzlich IDS 2.5, OCI, UGL, Open Masterdata, BMEcat. Für Österreich nicht ausdrücklich bestätigt |
| **Weinmann & Schanz** | Gegen eine [Nutzungserklärung](https://www.weinmann-schanz.de/de/de/download/anforderung-datanorm.html), die Daten sind vertraulich zu behandeln | IDS-Connect wird angeboten. Belieferung nach Österreich unklar |

Für Kunden fallen nach aktuellem Wissen **keine Kosten** an. Eine schriftliche Preisliste dazu wurde nicht gefunden.

## 4. Testdaten (IMPEX, Stand 17.11.2026)

Am 02.12.2026 von der öffentlichen Download-Seite geladen und analysiert.

**Format**
- Datanorm **4.0**: Kopfsatz mit `04EUR`, Felder durch `;` getrennt, Zeilenende CRLF.
- Zeichensatz **CP850** (DOS). Nur so werden Umlaute korrekt.

**Vollstand** (`Artikelstamm-per-17.11.2026.zip`, 18 MB, entpackt 158 MB)

| Satzart | Anzahl | Inhalt |
|---|---|---|
| A | 723.531 | Artikel. Preis in Cent, Rabattgruppe, Hauptwarengruppe, Mengeneinheit (fast immer `Stk`) |
| B | 723.531 | Zusatzdaten. Bei 489.123 Artikeln (~68 %) mit EAN |
| D, T | 199.885 / 322.560 | Lang- und Zusatztexte, teils italienisch |
| Z | 2.484 | Aktionspreise mit Zeitraum „von–bis“ |

- Die Datei enthält **1.207 Rabattgruppen** und **63 Hauptwarengruppen**.
- `datanorm.wrg` enthält die Namen der Warengruppen.
- Alle Preise haben Preiskennzeichen `1` und Preiseinheit `0`. Das ist nach meinem Verständnis der **Listenpreis pro 1 Stück**; gegen die Spezifikation noch nicht geprüft.

**Änderungsdatei** (`Aenderungen-per-17.11.2026.zip`, 160 KB)
- 2.931 A-Sätze: 2.215 neue oder geänderte (`N`), 716 Löschungen (`L`).
- Dazu Z-Sätze mit `N` (neu) und `A` (Änderung).

**Folgerung**
- Ohne Login gibt es nur Listenpreise. Einkaufspreise entstehen erst mit den **Rabattdateien des Users**.
- Deren Format ist noch unbekannt: Datanorm-Rabattsätze, Excel/CSV oder ein händlereigenes Format.
- Der Import muss Vollstand und Änderungen verarbeiten, CP850 lesen und Aktionspreise mit Datum berücksichtigen.

## 5. Architektur

```
             ┌────────── worker ──────────┐
 Datanorm ──►│ Import-Adapter je Format    │──► articles / article_texts / promo_prices
 ZIP/Datei   │ (DN4, DN5, CSV)             │
 Rabatte ───►│ Konditionen-Import          │──► discount_groups (pro Händler)
             │ Update-Abruf (zeitgesteuert)│
             └────────────────────────────┘
                                                  ▼
 Editor / Agent ──► searchArticles · comparePrices · fetchLivePrice · setPositionPrice
                                                  ▲
             ┌────────── worker ──────────┐       │
 Webshop ◄──►│ Shop-Adapter je Händler     │───────┘  (Live-Preis auf Anfrage, mit Cache)
 (Login)     │ HTTP-Login, Cookie-Session  │
             └────────────────────────────┘
```

Grundsatz aus MODERNISIERUNG.md: Jede Funktion gibt es **einmal als Service**. REST, MCP-Tools, UI und Agent
nutzen dieselbe Schicht.

### 5.1 Artikelindex (PostgreSQL)

- Fünf Händler mit je ~0,7 Mio. Artikeln ergeben **3–4 Mio. Zeilen**. Für PostgreSQL mit `pg_trgm` und
  Volltextsuche ist das unproblematisch.
- Suche über Kurztext, Artikelnummer, EAN und Hersteller, gefiltert nach Warengruppe und Händler.
- **Händlervergleich:** gleiche Artikel werden über die **EAN** zusammengeführt, ersatzweise über die
  **Hersteller-Artikelnummer**. Wie gut das trifft, messen wir erst an echten Dateien mehrerer Händler.
- Was nicht eindeutig zuzuordnen ist, erscheint als eigener Treffer. Raten wir nicht.

### 5.2 Import

- Der **Formatleser** verarbeitet Datanorm 4 zuerst; Datanorm 5 und CSV kommen, wenn ein Händler sie liefert.
- **Vollstand:** in eine Staging-Tabelle laden und danach die Daten des Händlers in einer Transaktion
  austauschen. So bleibt die Suche während des Imports nutzbar.
- **Änderungen:** `N` = einfügen oder ersetzen, `L` = als gelöscht markieren. Artikel werden nicht hart gelöscht,
  weil alte Positionen darauf verweisen.
- Jeder Import wird **protokolliert**: Datei, Datum, Anzahl, Fehler. Danach zeigt die App, was sich geändert hat:
  neue, gelöschte und teurer gewordene Artikel.
- **Konditionen:** Die Rabattgruppen pro Händler ergeben den Einkaufspreis, berechnet als
  Listenpreis × (1 − Rabatt). Das Format wird festgelegt, sobald die Rabattdateien des Users vorliegen.
- **Preise je 100/1000:** Rabatte werden vom Preis der Datei abgezogen, erst dann wird auf eine Einheit umgerechnet;
  verglichen wird ungerundet. Ist der Preis eines Stücks in Cent nicht darstellbar (Rundungsfehler über 0,5 %, z. B.
  4,50 €/1000), wird der Artikel überall in der Preiseinheit angeboten: Einheit „1000 Stk“, Preis 4,50 €, in der
  Position mit der Textzeile „Einheit: 1000 Stk“ (`catalogUnit`, `unitQuantity`, `priceSource.unitQuantity`).
- Ein Listenpreis von **0** heißt „unbekannt“: Er gilt nicht als günstigster, der Preis ist selbst einzutragen.
- **Grenzen:** Eine ZIP darf entpackt höchstens 1 GB groß sein (Holters Artikelstamm: 165 MB), Zeilen über 64 KB werden
  übersprungen und als Fehler gezählt.
- Je Lieferant läuft höchstens ein Import und ein Abruf (Unique-Index, Migration `0015`). Was beim Start des Servers noch
  als laufend eingetragen ist, wurde vom Neustart abgebrochen und gilt als fehlgeschlagen.
- Ein neuer Vollstand, eine Nettopreis- oder Rabattliste ersetzt die alte; wie viele Einträge dabei **weggefallen** sind,
  steht im Import-Ergebnis.

### 5.3 Automatische Updates

Die Bezugswege je Lieferant stehen in [lieferanten.md](lieferanten.md). Daraus folgt:

| Quelle | Lieferanten | Wie die App es holt |
|---|---|---|
| **HTTP** ohne Login | Holter (Monatswartung), IMPEX (Downloads), Hargassner (jährlich) | Adresse je Lieferant (mit Platzhaltern für Datum/Jahr); neu ist eine Datei, wenn sich Größe, Datum oder Prüfsumme ändern |
| **Datanorm-Postfach (IMAP)** | IMPEX und Holter (Rabatte, Nettopreise), Heinze (Rabattsätze), Hinweis-Mails von W&S, IMPEX, Hargassner, KNV | Absender-Domain → Lieferant. Anhänge werden importiert, Hinweis-Mails lösen den Abruf des Lieferanten aus. Das Postfach wird nur lesend geöffnet; welche Mails bearbeitet sind, merkt sich die App (Message-ID), nichts wird verschoben oder gelöscht |
| **Portal-Adapter** mit Login | GC Wagner, Weinmann & Schanz, Buderus, Sanitär Heinze (Anforderung) | Login über HTTP, Datei-Liste lesen, neue Dateien laden (siehe 5.4) |
| **Hochladen** | alle (Rückfall), KNV/NIBE | Einstellungen → Import |

**Täglicher Lauf** (im API-Server, einmal pro Nacht, auch von Hand startbar):

1. Postfach lesen → Anhänge importieren, Hinweise merken.
2. Je Lieferant mit HTTP- oder Portal-Quelle: prüfen, ob es eine neue Datei gibt (bei Hinweis-Mail sofort).
3. Neue Dateien in der richtigen Reihenfolge importieren: Artikel (Vollstand vor Änderung) → Preise → Rabatte.
4. Ergebnis ins Import-Protokoll („Letzte Importe“); bei Fehlern (Login abgelehnt, Seite umgebaut, Datei unvollständig)
   ein sichtbarer Hinweis in der App. Nach dem Import optional den Kontrollartikel des Händlers prüfen.

Jede geladene Datei wird mit Prüfsumme gespeichert, damit dieselbe Datei nie doppelt importiert wird.

**Umgesetzt (11.12.2026) für die HTTP-Quellen** (`services/supplierSources.ts`, `services/supplierFetch.ts`,
Migration `0013`):
- Je Lieferant eine **Abruf-Quelle** (`holter`, `impex`, `hargassner`) und „täglich abrufen“ (Einstellungen →
  Lieferanten). Der API-Server prüft alle 15 Minuten und ruft ab `SUPPLIER_FETCH_HOUR` (Standard 5 Uhr, Wien) einmal am
  Tag ab; `SUPPLIER_FETCH=false` schaltet das ab. „Jetzt abrufen“ startet einen Abruf von Hand.
- Neue Version = andere ETag bzw. Last-Modified + Größe (Kopfzeilen, kein Download); jede Version wird einmal
  importiert (`supplier_fetched_files`), jeder Lauf protokolliert (`supplier_fetch_runs`, „Letzter Abruf“).
- Der große Artikelstamm (Holter 165 MB, IMPEX) wird nur geladen, solange noch keiner da ist; danach halten die
  Änderungsdateien den Katalog aktuell. Änderungsdateien desselben Laufs gelten als „im Artikelstamm enthalten“.
- Holter: `ONLINE/…/DATANORM.001` (erstmalig), dann `W{JJMM01}/…/DATANORM.001` + `DATPREIS.002` (diesen und letzten
  Monat). IMPEX: Links „Artikelstamm-/Aenderungen-per-TT.MM.JJJJ.zip“ der Download-Seite. Hargassner:
  `VK-DATANORM_{Jahr}.zip` als Artikelstamm, `ET-DATANORM_{Jahr}.zip` als Ergänzung. Weil der Artikelstamm die
  Ersatzteile als entfallen markiert, werden sie nach jedem Import der VK-Datei wieder eingelesen.
- **Reihenfolge:** Die Dateien bauen aufeinander auf. Nur 404 heißt „gibt es (noch) nicht“; jeder andere Fehler beendet
  den Lauf bei dieser Datei, der nächste macht dort weiter. Eine Änderungsdatei, die älter ist als der neueste
  eingelesene Stand (auch von Hand hochgeladen), wird übersprungen und im Lauf vermerkt. Reine Rabatt- und
  Nettopreislisten zählen nicht als Stand der Artikel.
- Ein vom Neustart abgebrochener täglicher Abruf wird am selben Tag wiederholt (höchstens drei Läufe je Tag).
- **Login testen** (Einstellungen → Lieferanten): prüft die Werte aus dem Formular oder die gespeicherten, ohne zu
  speichern. Funktioniert mit den Portal-Adaptern (Schritt 5); bis dahin sagt die App, dass es noch nichts zu testen
  gibt.

**Umgesetzt (11.12.2026): Datanorm-Postfach** (`services/datanormMail.ts`, `services/datanormMailbox.ts`, Migration
`0014`):
- Gelesen wird das **E-Mail-Konto der App** (seit 02.01.2027: Einstellungen → E-Mail, ein Konto für Senden und
  Empfangen). Einstellungen → Lieferanten → Datanorm-Mails: „Weitergeleitet von“, „stündlich prüfen“, „Jetzt prüfen“, letzte Prüfung und die zuletzt
  bearbeiteten Mails (Absender, Betreff, was getan wurde – keine Mail-Inhalte).
- Je Lieferant **„Absender im Postfach“**: Domains (`impex.at`, gilt auch für Subdomains) oder genaue Adressen
  (`datanorm@sanitaer-heinze.com`, wenn von derselben Domain auch Werbung kommt).
- Es zählt der Absender der Mail selbst (From). Der Absender **weitergeleiteter** Mails (Resent-From, Reply-To,
  zitiertes „Von:“/„From:“, angehängte Mails samt deren Anhängen) gilt nur, wenn die Mail von einer Adresse oder Domain
  unter **„Weitergeleitet von“** kommt – sonst könnte sich jeder als Lieferant ausgeben. Solche Mails erscheinen als
  „nicht erkannt“ mit Hinweis auf dieses Feld.
- **Prüfung des Absenders:** Meldet der empfangende Mailserver im obersten `Authentication-Results`, dass SPF, DKIM oder
  DMARC für die Domain des Absenders fehlgeschlagen ist (auch „softfail“), wird nichts eingelesen (fehlgeschlagen, mit
  Grund). Fehlt die Prüfung, wird eingelesen und „Absender nicht geprüft“ vermerkt. Automatisch umgeleitete Mails
  scheitern oft an SPF: besser weiterleiten und den Weiterleiter eintragen.
- Ohne TLS von Beginn an ist STARTTLS Pflicht; das Passwort geht nie unverschlüsselt hinaus. Ändern sich Server, Port oder
  Benutzer, ist das Passwort neu einzugeben.
- Eine fehlerhafte Mail wird als fehlgeschlagen vermerkt und hält die anderen nicht auf. Läuft für den Lieferanten gerade
  ein Import oder Abruf, kommt die Mail bei der nächsten Prüfung wieder dran. Ein Verbindungsabbruch beendet die Prüfung
  als fehlgeschlagen.
- **Anhänge** (`.rab`, `DATPREIS.*`, `DATANORM.*`, `*.001`, `.wrg`, ZIP) werden eingelesen, Artikel vor Preisen vor
  Rabatten. **Hinweis-Mails** ohne Anhang (Betreff mit Datanorm, Artikelstamm, Preisliste, Update, …) starten den Abruf
  des Lieferanten, wenn er eine Abruf-Quelle hat. Mails eines bekannten Lieferanten, auf die keine Regel passt (z. B.
  Anhang in neuem Format), werden als **„nicht erkannt“** gewarnt (Einstellungen und Server-Log) – Zeichen, dass ein
  Lieferant den Weg geändert hat. Mails unbekannter Absender werden nur vermerkt und noch
  einmal angesehen, wenn sich „Absender im Postfach“ oder „Weitergeleitet von“ ändert.
- Bewusst **kein Sprachmodell**: Die Mails sind wenige und gleichförmig; feste Regeln sind nachvollziehbar und nicht per
  Mail-Inhalt beeinflussbar (Prompt-Injection). Änderungen zeigen sich als Warnung und werden in der Regel nachgezogen.
- Geprüft werden Mails der letzten 30 Tage, höchstens 50 je Lauf; jede Mail nur einmal (`mailbox_messages`).
- Mit den 46 Datanorm-Mails aus dem Export geprüft (Wegwerf-Datenbank): 5 mit Dateien eingelesen (IMPEX 2 × Rabatte +
  Nettopreise, Heinze 3 × Rabatte/ZIP), 13 Hinweise lösten Abrufe aus (IMPEX, Hargassner), 28 übergangen (Werbung,
  W&S-Hinweise ohne Abruf-Quelle).

**Zugangsdaten** (umgesetzt 11.12.2026): Tabelle `supplier_accounts`, ein Portal-Zugang je Lieferant (Login-Adresse,
Benutzer, Passwort). Das Passwort ist mit AES-256-GCM verschlüsselt (`services/secrets.ts`); der Schlüssel kommt aus
`SUPPLIER_SECRET_KEY` oder, wenn nicht gesetzt, per HKDF aus `BETTER_AUTH_SECRET`. Die API nimmt das Passwort nur
entgegen und gibt es nie zurück; entschlüsselt wird es nur für die eigenen Abrufe des Servers
(`supplierCredentials`). Eingabe in Einstellungen → Lieferanten, nur für Administratoren, nie für Agents. Das
E-Mail-Konto der App hat seinen eigenen Eintrag (`mail_account`) mit derselben Verschlüsselung.

**Datenstand je Lieferant** (umgesetzt 11.12.2026): Einstellungen → Lieferanten zeigt je Lieferant Artikelstamm,
Änderungen, Rabattgruppen und Nettopreise mit „Stand“ (Datum aus der Datei) und „eingelesen“ (Zeitpunkt des Imports)
bzw. „von Hand geändert“. Die Katalogseite zeigt den Stand des Artikelstamms. Mit dem automatischen Abruf kommen der
letzte Abrufversuch und Fehler dazu.

### 5.4 Webshop-Adapter (Live-Preis, Produktsuche)

Für jeden Händler gibt es ein kleines Modul mit einer festen Schnittstelle:

```ts
interface ShopAdapter {
  login(credentials): Promise<Session>          // HTTP-Formular-Login, Cookies speichern
  search(query): Promise<ShopHit[]>             // optional
  getPrice(articleNo): Promise<LivePrice>       // Nettopreis, Verfügbarkeit, Zeitpunkt
  listFiles?(): Promise<RemoteFile[]>           // Datanorm-Dateien im Kundenbereich (5.3)
  download?(file): Promise<File>
  selfTest(): Promise<void>                     // täglich einen bekannten Artikel abfragen
}
```

- **Technik:** `fetch`/undici mit Cookie-Jar (z. B. `tough-cookie`). Token aus HTML liest bei Bedarf `cheerio`.
  **Kein Headless-Chrome.**
- Nur wenn ein Login ohne JavaScript nicht geht, kommt ein leichter Headless-Browser wie **Lightpanda** zum
  Einsatz, und zwar nur für den Login.
- **Session:** Die Cookies werden gespeichert. Leitet der Shop zur Login-Seite um oder antwortet mit 401, loggt
  sich der Adapter einmal neu ein und versucht es erneut. Klappt es dann nicht, kommt eine **klare
  Fehlermeldung**; der Datanorm-Preis bleibt sichtbar.
- **Zugangsdaten** gibt der User in der App ein. Sie werden verschlüsselt in der Datenbank gespeichert, mit
  AES-GCM und einem Schlüssel aus der Umgebung. Sie stehen nicht im Code, nicht im Chat und nicht in Logs.
- **Rücksichtsvoll abfragen:** nur auf Anfrage, also pro Position oder Suche. Höchstens ein paar Anfragen pro
  Sekunde, Ergebnisse einige Stunden zwischenspeichern, kein Massenabruf.
- **Täglicher Selbsttest:** Er zeigt einen kaputten Adapter, bevor man ihn im Angebot braucht.
- **Endpunkte finden:** Der User loggt sich selbst im Shop ein und sucht einen Artikel. Die Netzwerk-Requests
  werden mitgelesen (Browser oder HAR-Export). Daraus entsteht der Adapter.
- **Grenzen:** Captchas und Zwei-Faktor-Login werden nicht automatisch gelöst. Bei so einem Shop bleibt nur
  Datanorm.

## 6. Preislogik pro Position

Für die Rechnung gibt es heute pro Position Einzelpreis und Rabatt in %. Dazu kommt eine **Preisherkunft**:

| Feld (neu) | Inhalt | Sichtbar für Kunden |
|---|---|---|
| `article` | Verweis auf Händler und Artikelnummer (optional) | nein |
| `listPriceCents` | Listenpreis zum Zeitpunkt der Übernahme (Momentaufnahme) | nur bei sichtbarem Rabatt |
| `purchasePriceCents` | Einkaufspreis (Liste minus Händlerrabatt oder Live-Preis) | **nie** |
| `priceSource`, `priceDate` | z. B. „Datanorm Holter 17.11.2026“ oder „Live Holter 02.12.2026 14:05“ | nein |

Vier Arten, den Preis zu setzen, alle über das bestehende Modell aus `unitPriceCents` und `discountPercent`.
Beispiel: Liste 1.000 €, Einkauf 600 €.

| Variante | Einzelpreis | Rabatt % | Kunde sieht | Intern |
|---|---|---|---|---|
| Listenpreis übernehmen | 1.000 € | 0 | 1.000 € | Marge 400 € (40 %) |
| Unsichtbarer Rabatt 10 % | 900 € | 0 | 900 € | 10 % unter Liste, Marge 300 € (33 %) |
| Sichtbarer Rabatt 10 % | 1.000 € | 10 | 1.000 € − 10 % = 900 € | Marge 300 € (33 %) |
| Eigener Preis | 900 € | 0 | 900 € | 10 % unter Liste, Marge 300 € (33 %) |

- **Marge** heißt hier Verkaufspreis minus Einkaufspreis, in € und in % vom Verkaufspreis. Sie steht nur im
  Editor, **nie im PDF**.
- Eine neue Prüfung im bestehenden Checks-System, z. B. „Marge unter X %“ oder „Verkauf unter Einkauf“, ist nur ein
  **Hinweis** und blockiert nichts.
- **Günstigster Händler:** Der Editor zeigt pro Position die Einkaufspreise aller Händler mit demselben Artikel;
  der günstigste ist markiert. Ein Klick wechselt den Händler. Der Verkaufspreis ändert sich dabei **nicht**
  automatisch.
- **Angebot → Rechnung:** Die Preisherkunft wird mitkopiert. Eine Aktualisierung auf den neuen Datanorm-Stand
  macht man nur auf Wunsch.

## 7. Agent und MCP-Werkzeuge

Diese Werkzeuge werden in Schritt 5 und 6 über die Service-Schicht angelegt:

| Werkzeug | Zweck |
|---|---|
| `searchArticles` | Artikelsuche im lokalen Index, gefiltert nach Händler und Warengruppe |
| `comparePrices` | Einkaufspreise aller Händler für einen Artikel |
| `fetchLivePrice` | Aktueller Preis über einen Shop-Adapter |
| `setPositionPrice` | Setzt den Preis einer Position: `list`, `hiddenDiscount`, `visibleDiscount` oder `custom` |
| `importCatalog` / `catalogStatus` | Import anstoßen, Stand und Fehler abfragen |

Beispiele für Aufträge im Chat:
- „Nimm überall Listenpreis minus 10 %, unsichtbar.“
- „Wo liegt die Marge unter 15 %?“
- „Ist der Holter-Preis noch aktuell?“

## 8. Phasen

1. **Datanorm-Import und Suche** mit den IMPEX-Testdaten:
   - Leser für Datanorm 4, CP850, Vollstand und Änderungen.
   - Tabellen, Suche und Übernahme in eine Position mit Listenpreis und Preisherkunft.
   - Tests mit Ausschnitten der echten Datei.
2. **Konditionen und Händlervergleich:**
   - Rabattdateien importieren, Einkaufspreis und Marge im Editor anzeigen.
   - Zuordnung über EAN, günstigsten Händler anzeigen.
   - Die vier Preis-Varianten aus Abschnitt 6.
   - *Braucht die Dateien des Users.*
3. **Automatische Updates** (Reihenfolge, Stand 11.12.2026):
   1. Importer: **Rabattsätze (R, `.rab`)** und **Preissätze (P, `Datpreis`)** – Testdateien aus den Mails von IMPEX und
      Heinze. ✅ 11.12.2026
   2. **Zugangsdaten-Speicher** (verschlüsselt) und Einstellungen → Lieferanten (Quellen, Zugänge, letzter Abruf). ✅ 11.12.2026
   3. **Täglicher Lauf** mit HTTP-Quellen: Holter, IMPEX, Hargassner. ✅ 11.12.2026
   4. **Datanorm-Postfach** (IMAP) mit Absender-Regeln. ✅ 11.12.2026
   5. **Portal-Adapter** für Downloads: Weinmann & Schanz, GC Wagner, Buderus, Sanitär Heinze.
4. **Erster Shop-Adapter** (Holter oder IMPEX):
   - Endpunkte gemeinsam mit dem User ermitteln.
   - Live-Preis auf Knopfdruck, Selbsttest, Fehleranzeige.
   - Danach weitere Händler nach demselben Muster.
5. **Agent:** die MCP-Werkzeuge aus Abschnitt 7 im Mastra-Agenten (siehe AGENT-KONZEPT.md).
6. *Später:* IDS-Connect / Open Masterdata, falls ein Händler es freischaltet.

Phase 1 lässt sich schon vor dem neuen Editor als API und MCP-Werkzeug bauen und testen. Die Übernahme in die
Position braucht den Editor aus Schritt 3.

### Umsetzungsstand (02.12.2026)

**Phase 1 und der Backend-Teil von Phase 2 sind gebaut.** Import von Katalogen und Rabattgruppen: Einstellungen → Import
(auch „Katalog importieren“ in der Katalogseite).

| Teil | Wo | Stand |
|---|---|---|
| Datanorm-4-Leser | `packages/shared/src/datanorm.ts` | Liest CP850, Windows-1252 und UTF-8 und setzt A-, B-, D-, Z- und T-Sätze sowie Warengruppen zusammen. Echte IMPEX-Datei: 723.531 Artikel in ca. 5 s, 0 Fehler |
| Tabellen | `apps/api/src/db/schema/catalog.ts`, Migration `0008_catalog` | Lieferanten, Artikel, Langtexte, Warengruppen, Rabattgruppen, Import-Protokoll. Trigram-Index, wo `pg_trgm` verfügbar ist |
| Import | `apps/api/src/services/catalog.ts` | ZIP oder Einzeldatei, läuft im Hintergrund mit Protokoll. Vollstand oder Änderungen werden aus Kopfsatz und Dateiname erkannt; es gibt einen Schutz gegen unvollständige Vollstände. Echter IMPEX-Vollstand in PostgreSQL 17: 84 s, ca. 310 MB Speicher. Änderungsdatei: 0,5 s |
| Suche, Artikel, Preisvergleich | REST `/api/catalog/*`; MCP `search_articles`, `get_article`, `compare_prices`, `list_suppliers` | Echte Daten: Suche in 5–90 ms. Abgleich über die EAN, günstigster Einkaufspreis zuerst |
| Rabattgruppen | REST `PUT /api/suppliers/{id}/discount-groups` | Als Liste oder Text „Rabattgruppe;Prozent;Bezeichnung“ (aus Excel einfügbar). Ergibt den Einkaufspreis |
| Preisherkunft an Positionen | `PriceSourceSchema` in `packages/shared/src/schemas.ts`; `pricing.ts` | Optionales Feld `priceSource` mit Lieferant, Artikel, Listen- und Einkaufspreis, Herkunft und Stand. Wird nicht gedruckt und beim Umwandeln von Angebot zu Rechnung übernommen. Neue Prüfung `BELOW_PURCHASE_PRICE` (Warnung) |
| Position aus Artikel | REST `POST /api/catalog/position`; MCP `article_to_position` | Preisarten `list`, `hiddenDiscount`, `visibleDiscount`, `markup`, `custom`, jeweils mit Marge |

| Rabatt- und Preisdateien (11.12.2026) | `datanorm.ts` (R- und P-Sätze), Tabelle `catalog_net_prices` (Migration `0011`) | `.rab` → Rabattgruppen, `Datpreis` mit Preiskennzeichen 2 → persönliche Nettopreise (gehen vor dem Rabatt), Preiskennzeichen 1 → neuer Listenpreis. Eine Rabatt- bzw. Nettopreisliste ersetzt die bisherige (Schutz gegen Teil-Listen). Echte IMPEX-Dateien: 1.269 Rabattgruppen, 16.597 Nettopreise in < 1 s |

**Noch offen**
- Automatischer Abruf: Portal-Adapter (Phase 3, Schritt 5).
- Webshop-Adapter (Phase 4).
- Oberfläche im Editor: Suche in der Zeile, Händlervergleich und Marge.
- Datanorm 5.

## 9. Offene Punkte

| Was | Von wem | Gebraucht ab |
|---|---|---|
| Datanorm- und Rabattdateien aller Händler (z. B. Import-Ordner der Altsoftware) | User | Phase 2 |
| Format der Rabattdateien | aus den Dateien | Phase 2 |
| Wie oft kommen Updates pro Händler, und gibt es Abruf per E-Mail/FTP? | Händler bzw. Kontaktperson | Phase 3 |
| Mit Login: Download-Ort der Datanorm-Datei im Kundenbereich | User und Browser-Sitzung | Phase 3 |
| Shop-Endpunkte für Preis und Suche | User loggt sich ein, Requests mitlesen | Phase 4 |
| Bedeutung von Preiskennzeichen und B-Satz-Feldern gegen die Datanorm-4-Spezifikation prüfen | Entwicklung | Phase 1 |
| Belieferung nach Österreich durch Weinmann & Schanz | User | — |

### Kurze Anfrage an die Kontaktpersonen (optional)

> Grüß Sie,
>
> wir stellen unsere Angebots- und Rechnungssoftware auf eine eigene Lösung um und übernehmen dafür weiterhin Ihre
> Datanorm-Daten und unsere Rabattgruppen. Drei kurze Fragen dazu:
>
> 1. Können Sie uns die Datanorm-Updates automatisch zukommen lassen (z. B. per E-Mail oder FTP), oder gibt es eine
>    feste Download-Adresse?
> 2. Wie oft werden Artikelstamm und Rabatte aktualisiert?
> 3. Ist es in Ordnung, wenn unsere Software einzelne aktuelle Preise mit unserem Kunden-Login aus Ihrem Webshop
>    abruft (nur bei Bedarf, kein Massenabruf)?
>
> Danke und freundliche Grüße
> Haustechnik Esterbauer

## 10. Rechtliches und Risiken

- **Datenbankschutz** (§§ 76c, 76d UrhG): Das systematische Auslesen eines ganzen Shops ist riskant. Einzelne
  Abfragen auf Anfrage mit dem eigenen Login sind eine **Grauzone**, aber deutlich unkritischer. Frage 3 der Anfrage
  oben schafft Klarheit.
- **Vertraulichkeit:** Datanorm und Konditionen (z. B. bei W&S) bleiben auf dem eigenen Server und gehen nicht an
  Dritte.
- **Wartung:** Shop-Adapter brechen bei Umbauten. Das wird durch Selbsttest und Fehlermeldung abgefangen; Datanorm
  bleibt die verlässliche Basis.
- **Kontosperre:** Eine Sperre bei auffälligem Abrufverhalten wird durch niedrige Abfragerate, Cache und Abruf nur
  auf Anfrage vermieden.

## Quellen

- IMPEX Downloads: https://www.impex.at/downloads/
- GC-Gruppe Schnittstellen: https://www.gc-gruppe.de/schnittstellen
- Weinmann & Schanz Datanorm-Anforderung: https://www.weinmann-schanz.de/de/de/download/anforderung-datanorm.html
- ITEK IDS-Connect: https://www.itek.de/en/beratung/standardisierung/ids-connect
- ITEK Open Masterdata: https://www.itek.de/en/beratung/standardisierung/open-masterdata
- Datanorm-Spezifikation: Fachbuch Krammer Verlag (Hinweis: https://schiessl-kaelte.com/de_DE/download/asset?id=40003);
  inoffizieller Leitfaden: https://www.digistore24.com/product/158669
