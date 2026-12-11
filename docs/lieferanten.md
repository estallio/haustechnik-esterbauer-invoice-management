# Lieferanten: Datanorm-Bezug und Aktualisierung

Stand: 11.12.2026 · Arbeitsliste zu [lieferanten-integration.md](lieferanten-integration.md) (Abschnitt 3 „Händler und Zugänge“)

Ziel: Für jeden Lieferanten festhalten, **woher die Datanorm-Dateien und Rabattgruppen kommen** und **wie sie automatisch
aktualisiert werden können**. Danach wird je Lieferant der passende Abruf gebaut (siehe „Wege“ unten).

**Nicht in dieses Repo:** Zugangsdaten, Kundennummern, Ansprechpartner mit Telefonnummern und Konditionen. Zugangsdaten
kommen später verschlüsselt in die App-Datenbank, nie in Dateien.

## Wege der Aktualisierung

| Kürzel | Weg | Was die App dafür braucht |
|---|---|---|
| **HTTP** | Öffentlicher Download ohne Login (feste Adresse) | Adresse; regelmäßiger Abruf, Import nur bei neuer Datei |
| **FTP** | FTP/SFTP-Zugang des Händlers | Host, Benutzer, Passwort (verschlüsselt gespeichert) |
| **MAIL** | Händler schickt die Datei oder einen Link per E-Mail | Eigenes Postfach (IMAP); Zuordnung Absender → Lieferant |
| **PORTAL** | Download nur im Kundenbereich des Webshops | Login je Händler; Abruf je Händler eigens gebaut, bricht bei Umbauten |
| **MANUELL** | Datei kommt unregelmäßig (z. B. Rabattgruppen einmal im Jahr) | Einstellungen → Import |
| **DN-ONLINE** | Über TAIFUN DATANORM Online | Zertifizierung bei TAIFUN eBusiness – vorerst nicht |

## Liste

Legende: ✅ geprüft · ❓ offen · — gibt es nicht

| Lieferant | Art | Ort | Shop / Portal | Datanorm im Portal | Rabattgruppen | Weg für die Automatik | Stand |
|---|---|---|---|---|---|---|---|
| **GC Wagner** (Wagner Haustechnik KG, GC-Gruppe) | Großhandel | ❓ | [GC ONLINE PLUS Österreich](https://gconlineplus.at) → Download → Datanorm | ✅ monatlich: Artikelstamm (Vollstand) und Änderungen, nur nach Login (Details unten) | ✅ monatlich im Portal: persönliche Rabattgruppen- und Preispflege | **PORTAL** (Login) – oder DATANORM Online | Portal geprüft 11.12.2026 |
| **Holter** | Großhandel | Wels | [HOLTER Online](https://online.holter.at) → Werkzeuge → Datanorm | ✅ Datanorm 4.0: Vollstand und monatliche Wartung, Adressen ohne Login abrufbar (Details unten) | ✅ nur „als E-Mail anfordern“ | **HTTP** (monatlich) + **MAIL** (Rabattgruppen, Nettoliste) | Portal geprüft 11.12.2026 |
| **IMPEX** | Großhandel | Steyr | [Webshop](https://shop.impex.at) → DATANORM | ✅ öffentlich unter [impex.at/downloads](https://www.impex.at/downloads/) (Vollstand + Änderungen, ZIP, Datanorm 4.0, CP850); im Shop zusätzlich per E-Mail | ✅ Rabatte und Nettopreise nur **per E-Mail anfordern** (frei wählbare Adresse) | **HTTP** (Artikel) + **MAIL** (Rabatte, Nettopreise) | Portal geprüft 11.12.2026; Testdaten importiert |
| **Sanitär Heinze** | Großhandel | ❓ | ❓ | ❓ | ❓ | ❓ | Portal prüfen |
| **Weinmann & Schanz** | Großhandel | DE | [weinmann-schanz.de](https://www.weinmann-schanz.de) | Gegen [Nutzungserklärung](https://www.weinmann-schanz.de/de/de/download/anforderung-datanorm.html) | ❓ | ❓ | Portal prüfen |
| **Hargassner** | Hersteller (Heizkessel) | ❓ | ❓ | ❓ (Hersteller liefern oft Preislisten statt Datanorm) | ❓ | ❓ | Portal prüfen |
| **KNV** | Hersteller (Wärmepumpen) | ❓ | ❓ | ❓ | ❓ | ❓ | Portal prüfen |
| **Nöbauer** | ❓ | ❓ | ❓ | ❓ | ❓ | ❓ | Portal prüfen |

Lieferanten laut Taifun (Stand 11.12.2026). **SHT** ist kein Lieferant und wurde gestrichen.

## Ablauf der Portal-Prüfung

Je Lieferant, gemeinsam im Browser:

1. Der Benutzer meldet sich selbst an (Passwort tippt nur er).
2. Gesucht wird nur nach Bereichen wie „Datanorm“, „Download“, „Artikelstamm“, „Preisdaten“, „Schnittstellen“.
   Bestellungen, Rechnungen, Kundendaten und Lieferadressen werden nicht geöffnet.
3. Ergebnis je Lieferant in die Liste: Gibt es einen Download? Vollstand/Änderungen? Format und Version? Feste Adresse
   oder nur nach Login? Rabattgruppen dabei? Angebot von E-Mail-Versand oder FTP?
4. Heruntergeladen wird dabei nichts ohne ausdrückliches OK.

## Ergebnisse der Portal-Prüfung

### Holter (11.12.2026)

HOLTER Online → Werkzeuge → **Datanorm** (Seite `O4190W.PGM`). Alles Datanorm **4.0**, Preisliste `PL3`.

| Was | Datei / Weg | Größe, Stand |
|---|---|---|
| **Vollstand** („Neuanlage – Kompletter Artikelstamm“) | `https://online.holter.at/HO/PREIWA/ONLINE/PL3/V40/DATANORM.001` | 164,5 MB, Stand 01.12.2026 |
| Langtexte (optional) | `…/ONLINE/PL3/V40/DATANORM.008` | – |
| **Monatliche Wartung** (Änderungen + Preise) | `…/W{JJMMTT}/PL3/V40/DATANORM.001` und `DATPREIS.002`, z. B. `W261201` | 1,8 MB (Dezember), immer zum Monatsersten |
| Änderungsmitteilung, Begleitbrief | `…/W{JJMMTT}/PL3/AENMITT.PDF`, `BRIEF.PDF` | PDF |
| Archiv | Liste der letzten Monate (W260701 … W261201) | – |
| **Rabatt- und Warengruppen** | nur **„als E-Mail anfordern“** | – |
| **Persönliche Nettoliste** | nur **„als E-Mail anfordern“** (Datanorm) | – |
| Montagezeiten (optional) | „als E-Mail anfordern“ | – |
| Rabattkarte | „als E-Mail anfordern“ (PDF) | – |

- Die Datei-Adressen antworten **ohne Anmeldung** (HTTP 200, geprüft nur mit den Kopfzeilen, nichts geladen). Die
  Monatsadresse ist vorhersagbar (`W` + Datum des Monatsersten).
- Außerdem Berichte im Portal: Nettopreis-, Mengeneinheits-, Rabatt- und Preisänderungen, Löschartikel.
- **Automatik:** monatlich am Ersten die Wartungsdateien per HTTP holen und als Änderung importieren; den Vollstand nur
  bei Neuanlage oder zur Kontrolle. Rabattgruppen und Nettoliste kommen per E-Mail → Postfach-Abruf (**MAIL**).
- Offen: `DATPREIS.002` (Datanorm-Preisdatei) muss der Importer noch verarbeiten; prüfen mit der echten Datei.

### GC Wagner (11.12.2026)

GC ONLINE PLUS Österreich (Portal der Wagner Haustechnik KG) → **Download → Schnittstellendaten → Datanorm**
(`/p/download-center/category/DTN`). Daneben UGL-Dateien je Vorgang (Bestellungen, nicht relevant).

| Datei (Beispiel Dezember 2026) | Erstellt | Rhythmus |
|---|---|---|
| „Datanorm GC Österreich – Dezember 2026 – **Artikelstamm**“ | 29.11.2026 | monatlich, Monatsende |
| „Datanorm GC Österreich – Dezember 2026 – **Änderung Artikel**“ | 24.11.2026 | monatlich, um den 24. |
| „**Persönliche Rabattgruppenpflege**“ | 27.11.2026 | monatlich |
| „**Persönliche Preispflege**“ (persönliche Nettopreise) | 27.11.2026 | monatlich |

- Alles nur **nach Login**, Download über Knöpfe im Portal (keine festen öffentlichen Adressen gesehen).
- Ältere Monate stehen in derselben Liste (Oktober, November …).
- Kein Hinweis auf E-Mail-Versand, Abo, IDS oder Open Masterdata im Portal gefunden.
- **Automatik:** Abruf mit dem Portal-Login (**PORTAL**): monatlich die vier Dateien holen, Artikelstamm/Änderung als
  Datanorm importieren, Rabattgruppen- und Preispflege als Konditionen. Alternative: GC ist bei TAIFUN DATANORM Online
  dabei (Zertifizierung nötig, vorerst nicht).
- Offen: Format der „Persönlichen Rabattgruppen-“ und „Preispflege“ (vermutlich Datanorm-Rabatt- bzw. Preissätze) mit
  einer echten Datei prüfen.

### IMPEX (11.12.2026)

Webshop (Anmeldung mit Kartennummer) → **DATANORM** (`Datanorm.do`): „DATANORM-Importdateien per E-Mail zusenden“ mit
Auswahl **Artikelstamm**, **Artikelstamm-Änderungen** (zuletzt per 03.12.2026), **Rabatte**, **Nettopreise** und einem
Feld für die **E-Mail-Adresse** (frei wählbar, also auch ein eigenes Import-Postfach).

- Artikelstamm und Änderungen gibt es zusätzlich öffentlich ohne Login unter impex.at/downloads (siehe Testdaten oben).
- Rabatte und Nettopreise gibt es **nur** über die E-Mail-Anforderung; im Shop selbst keine Download-Datei.
- **Automatik:** Artikel per **HTTP** von der öffentlichen Seite; Rabatte/Nettopreise im Shop an das Import-Postfach
  anfordern → **MAIL**. Die Anforderung selbst ist ein Formular im Shop (anfangs von Hand, z. B. nach Konditionsänderungen).
- Offen: Format der Rabatt- und Nettopreis-Datei mit einer echten Datei prüfen.
