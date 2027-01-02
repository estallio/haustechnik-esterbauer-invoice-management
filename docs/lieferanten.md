# Lieferanten: Datanorm-Bezug und Aktualisierung

Stand: 11.12.2026 · Arbeitsliste zu [lieferanten-integration.md](lieferanten-integration.md) (Abschnitt 3 „Händler und Zugänge“)

Ziel: Für jeden Lieferanten festhalten, **woher Artikelstamm, Rabattgruppen und Nettopreise kommen** und **wie sie
automatisch aktualisiert werden**. Quellen: Portal-Prüfung im Browser (11.12.2026) und die bisherigen Datanorm-E-Mails
(Export „Datanorm per Email“, 2022–2026; Werbung und Newsletter aussortiert).

**Nicht in dieses Repo:** Zugangsdaten, Kundennummern, Download-Tokens, Ansprechpartner mit Telefonnummern und
Konditionen. Zugangsdaten kommen verschlüsselt in die App-Datenbank, nie in Dateien.

## Wege der Aktualisierung

| Kürzel | Weg | Was die App dafür braucht |
|---|---|---|
| **HTTP** | Öffentlicher Download ohne Login (feste oder vorhersagbare Adresse) | Adresse; täglicher Blick, Import nur bei neuer Datei |
| **MAIL** | Händler schickt die Datei als Anhang oder eine Hinweis-Mail | Datanorm-Postfach (IMAP); Zuordnung Absender → Lieferant |
| **PORTAL** | Download nur nach Login im Kundenbereich | Zugangsdaten je Händler (verschlüsselt); Adapter je Händler, bricht bei Umbauten |
| **MANUELL** | Datei kommt selten oder nur auf Anfrage | Einstellungen → Import |
| **OMD / IDS** | Live-Schnittstellen des Händlers | Später für die Live-Suche (siehe unten) |
| **DN-ONLINE** | Über TAIFUN DATANORM Online | Zertifizierung bei TAIFUN eBusiness – vorerst nicht |

## Übersicht

Legende: ✅ geprüft · ❓ offen · — gibt es nicht

| Lieferant | Art | Artikelstamm | Rabatte / Nettopreise | Rhythmus | Weg | Stand |
|---|---|---|---|---|---|---|
| **Holter** (Wels) | Großhandel | ✅ ohne Login, feste Adressen, Datanorm 4.0 | ✅ nur „als E-Mail anfordern“ | monatlich zum 1. | **HTTP** + **MAIL** | Portal geprüft |
| **IMPEX** (Steyr) | Großhandel | ✅ ohne Login unter impex.at/downloads, Datanorm 4.0 | ✅ im Shop „per E-Mail zusenden“ (`Datanorm.rab`, `Datpreis.001`), Adresse frei wählbar | ca. monatlich, unregelmäßig; Hinweis-Mail mit Kontrollartikel | **HTTP** + **MAIL** | Portal + Mails geprüft |
| **GC Wagner** (GC-Gruppe) | Großhandel | ✅ nur nach Login (GC ONLINE PLUS) | ✅ nur nach Login: persönliche Rabattgruppen- und Preispflege | monatlich | **PORTAL** (oder DN-ONLINE/IDS, Zugang vorhanden) | Portal + Mails geprüft |
| **Weinmann & Schanz** (DE) | Großhandel | ✅ nur nach Login: Grund- und Änderungsdatei, Datanorm 4.0 und 5.0, Archiv, CSV | ❓ keine eigene Datei gesehen | monatlich; Hinweis-Mail „Aktualisierung …“ | **PORTAL**, ausgelöst per **MAIL** | Portal + Mails geprüft |
| **Sanitär Heinze** | Großhandel | ✅ Datanorm 4.0 im Shop-Servicebereich (bei uns derzeit leer) bzw. per Mail | ✅ im Shop „Dateien anfordern“ (Rabattsatz, Preissatz); bisher `datanorm.rab` per Mail vom Datanorm-Team | bei Änderungen | **MAIL** (+ PORTAL) | Portal + Mails geprüft |
| **Hargassner** | Hersteller (Kessel) | ✅ ohne Login: `VK-DATANORM_{Jahr}.zip` (Geräte), `ET-DATANORM_{Jahr}.zip` (Ersatzteile) | — | jährlich (Preisliste, Mai) | **HTTP** | Portal + Mails geprüft |
| **KNV / NIBE Österreich** | Hersteller (Wärmepumpen) | ✅ `NIBE_Datanorm_{Jahr}.zip`; Partnernet derzeit abgeschaltet, Unterlagen per OneDrive auf Anfrage | — | jährlich (Jänner) | **MANUELL** | Portal + Mails geprüft |
| **Buderus** (Bosch) | Hersteller | ✅ nur nach Login (Partner Portal): Gesamtkatalog und Änderungsdienst, V4 und V5 | ✅ Sondernettopreisdatei (V4/V5) im Portal | mehrmals im Jahr (zuletzt 09/2026 → 01/2027) | **PORTAL** | Portal geprüft |

Lieferanten laut Taifun (Stand 11.12.2026). **SHT** ist kein Lieferant. **Nöbauer** (kein Zugang, keine Mails) und
**Stocker** (Kamine) sind vorerst zurückgestellt.

## Rabatt- und Preisdateien im Importer

Der Datanorm-Importer liest Artikel-, Text-, Aktions- und Warengruppensätze (A, B, D, T, Z, S) und seit 11.12.2026 auch:

| Datei | Satzart | Kommt von | Inhalt |
|---|---|---|---|
| `Datanorm.rab` / `datanorm.rab` | **R** (Rabattsatz) | IMPEX, Sanitär Heinze, vermutlich Holter und GC | Rabatt je Rabattgruppe → ersetzt das Eintippen in „Rabattgruppen“ |
| `Datpreis.001` / `DATPREIS.002` | **P** (Preissatz, bis zu 3 Artikel je Zeile) | IMPEX (Nettopreise), Holter (Monatswartung), vermutlich GC und Heinze | Neue Listen- oder persönliche Nettopreise je Artikel |

**Umgesetzt am 11.12.2026** (Einstellungen → Import → Datanorm-Katalog). Geprüft mit den echten Dateien von IMPEX und
Heinze aus den Mails; Holters `DATPREIS.002` und die GC-Pflegedateien sind noch ungeprüft.

## Datanorm-Postfach (MAIL)

Geplant ist ein eigenes Postfach (z. B. `datanorm@…`), in das alle Mails mit „Datanorm“ weitergeleitet werden. Die App
liest es täglich per IMAP:

| Mail | Erkennung | Aktion |
|---|---|---|
| Mit Datanorm-Anhang (`.rab`, `Datpreis.*`, `DATANORM.*`, `.zip`) | Absender-Domain → Lieferant | Anhang importieren (Rabatte, Preise oder Artikel) |
| Hinweis „Update steht bereit“ (W&S, IMPEX, KNV, Hargassner) | Absender + Betreff | Abruf des Lieferanten auslösen (HTTP oder PORTAL) |
| Links auf Datanorm-ZIPs (Hargassner) | Link im Text, Domain des Lieferanten | Datei laden und importieren |
| Sonstiges (Newsletter, Werbung) | keine Regel trifft | liegen lassen, nicht importieren |

Absender laut bisherigen Mails: `impex.at` (Info + Webshop), `sanitaer-heinze.com` (Datanorm-Team), `weinmann-schanz.de`,
`hargassner.com`, `knv.at`, `gc-gruppe.at`. In der App je Lieferant unter „Absender im Postfach“ eintragen (Domain oder
genaue Adresse). Leitet jemand die Mails von Hand weiter, gehört dessen Adresse oder die eigene Domain in den
Einstellungen → Lieferanten → Datanorm-Mails unter „Weitergeleitet von“; sonst zählt der ursprüngliche Absender nicht (Schutz vor gefälschten
Lieferanten-Mails, Einzelheiten in [lieferanten-integration.md](lieferanten-integration.md), 5.3). Hinweis-Mails lösen nur bei Lieferanten mit Abruf-Quelle etwas aus (heute Holter, IMPEX, Hargassner);
die W&S-Hinweise werden mit dem Portal-Adapter wirksam.

## Live-Suche (zurückgestellt)

IDS-Connect und Open Masterdata werden vorerst **nicht** gebaut (Entscheidung 11.12.2026). Beides bräuchte mehr als die
eigenen Zugangsdaten: IDS die ITEK-Spezifikation (und ist eine Warenkorb-, keine Suchschnittstelle), OMD zusätzlich eine
Client-ID für die Software. Angeboten werden sie von Sanitär Heinze (OMD), Weinmann & Schanz (IDS) und GC Wagner (IDS).

## Ablauf der Portal-Prüfung

Je Lieferant, gemeinsam im Browser:

1. Der Benutzer meldet sich selbst an (Passwort tippt nur er).
2. Gesucht wird nur nach Bereichen wie „Datanorm“, „Download“, „Artikelstamm“, „Preisdaten“, „Schnittstellen“.
   Bestellungen, Rechnungen, Kundendaten und Lieferadressen werden nicht geöffnet.
3. Ergebnis je Lieferant in die Liste.
4. Heruntergeladen wird dabei nichts ohne ausdrückliches OK.

## Ergebnisse je Lieferant

### Holter

HOLTER Online → Werkzeuge → **Datanorm** (Seite `O4190W.PGM`). Alles Datanorm **4.0**, Preisliste `PL3`.

| Was | Datei / Weg | Größe, Stand |
|---|---|---|
| **Vollstand** („Neuanlage – Kompletter Artikelstamm“) | `https://online.holter.at/HO/PREIWA/ONLINE/PL3/V40/DATANORM.001` | 164,5 MB, Stand 01.12.2026 |
| Langtexte (optional) | `…/ONLINE/PL3/V40/DATANORM.008` | – |
| **Monatliche Wartung** (Änderungen + Preise) | `…/W{JJMMTT}/PL3/V40/DATANORM.001` und `DATPREIS.002`, z. B. `W261201` | 1,8 MB (Dezember), immer zum Monatsersten |
| Änderungsmitteilung, Begleitbrief | `…/W{JJMMTT}/PL3/AENMITT.PDF`, `BRIEF.PDF` | PDF |
| **Rabatt- und Warengruppen**, **persönliche Nettoliste** | nur **„als E-Mail anfordern“** | – |

- Die Datei-Adressen antworten **ohne Anmeldung** (nur Kopfzeilen geprüft). Die Monatsadresse ist vorhersagbar.
- **Automatik:** am Monatsersten die Wartung per HTTP holen; Rabattgruppen und Nettoliste ans Postfach anfordern.
- **Echter Abruf 11.12.2026:** Wartung November + Dezember (4 Dateien, ≈ 4 MB) ohne Fehler eingelesen: 9.491 bzw.
  9.564 Artikel in `DATANORM.001`; `DATPREIS.002` sind **Listenpreise mit Rabattgruppe je Artikel**
  (Rabattkennzeichen `0`, z. B. `J12A`; Dezember 3.779 Preise, 46 Gruppen).

### IMPEX

- Webshop → **DATANORM** (`Datanorm.do`): „per E-Mail zusenden“ mit Auswahl Artikelstamm, Änderungen, **Rabatte**,
  **Nettopreise** und frei wählbarer E-Mail-Adresse.
- Die Webshop-Mail (`impex_webshop@impex.at`) enthält `Datanorm.rab` (≈ 1.270 Rabattsätze) und `Datpreis.001`
  (≈ 17.000 Preissätze) als Anhang.
- Info-Mails (`info@impex.at`) „Datanorm per TT.MM.JJJJ“ kündigen neue Stände an, mit Kontrollartikel und Bruttopreis
  (2026: 03.02., 17.03., 17.04., 19.05., 02.06., 17.06., 14.07., 04.08., 02.09., 16.10., 17.11., 03.12.).
- **Automatik:** Info-Mail oder täglicher Blick → Artikel per HTTP; Rabatte/Nettopreise kommen als Anhang ins Postfach.
  Der Kontrollartikel kann nach dem Import automatisch geprüft werden.

### GC Wagner

GC ONLINE PLUS Österreich → **Download → Schnittstellendaten → Datanorm** (`/p/download-center/category/DTN`).

| Datei (Beispiel Dezember 2026) | Erstellt | Rhythmus |
|---|---|---|
| „Datanorm GC Österreich – Dezember 2026 – **Artikelstamm**“ | 29.11.2026 | monatlich, Monatsende |
| „… – **Änderung Artikel**“ | 24.11.2026 | monatlich, um den 24. |
| „**Persönliche Rabattgruppenpflege**“ | 27.11.2026 | monatlich |
| „**Persönliche Preispflege**“ (persönliche Nettopreise) | 27.11.2026 | monatlich |

- Alles nur **nach Login**, Download über Knöpfe (Single-Page-App).
- GC hat 2024 per Mail Zugangsdaten für **„SHK Datanorm Online / IDS“** (Server gconlineplus.at, Kunden-ID, Benutzer)
  und einen **SFTP-Zugang für UGL** (Bestellungen) geschickt. Die Daten stehen nicht im Repo.
- **Automatik:** Portal-Adapter, monatlich die vier Dateien.

### Weinmann & Schanz

Kundencenter → **Datanorm & IDS** (`/de/de/kundencenter/datanorm.html`), Nutzungsvertrag 2024 unterschrieben.

| Datei (Dezember 2026) | Größe |
|---|---|
| Grundversion 4.0 `Datanorm4_WS_Grund_122026` / 5.0 `Datanorm5_WS_Grund_122026` | 8,8 / 9,9 MB |
| Änderungsdatei 4.0 `Datanorm4_WS_Aenderungen_122026` / 5.0 | 9,4 / 10,5 MB |
| Artikelstamm als CSV `WS_Artikelstammdaten` | 82,1 MB |
| Archiv aller früheren Versionen | – |

- Download nur nach Login. Die Links bestehen aus einem festen Pfad (z. B. `current/changes/version_4/…_MMJJJJ.zip`)
  und einem **Anmelde-Token (gültig ≈ 40 Stunden)**.
- Monatliche Mail „Datanorm | Aktualisierung {Monat}“ von `verkauf@weinmann-schanz.de`; Prüfartikel **01 001 01**
  enthält Version und Datum.
- Eigene Rabattdatei nicht gesehen (Nettopreise vermutlich im Datanorm).
- **Automatik:** Hinweis-Mail → Portal-Adapter lädt die Änderungsdatei 4.0.

### Sanitär Heinze

Shop → Service → **Datanorm** (`service-datanorm`). Laut FAQ: Erstausrüstung, monatliche Pflegesätze und
kundenspezifische Rabatt- und Preisdaten (Format 4.0); „Dateien anfordern“ mit Auswahl **Rabattsatz** und **Preissatz**.

- Bei unserem Konto derzeit keine Dateien und keine Historie.
- Das Datanorm-Team (`…@sanitaer-heinze.com`) schickt bei Rabattänderungen `datanorm.rab` per Mail (2025, 2026),
  2022 auch eine Änderungsdatei als ZIP.
- **Open Masterdata** wird offiziell unterstützt (eigener Shop-Benutzer mit Berechtigung „OMD“).
- **Automatik:** Mails ins Postfach; Artikelstamm klären (Pflegesätze per Mail oder im Shop).

### Hargassner

- Preislisten-Mail (`verkauf@hargassner.com`, jährlich, 2026 am 30.04.) mit festen Links unter
  `https://downloads.hargassner.at/preisliste-{Jahr}/`: `VK-DATANORM_{Jahr}.zip` (Geräte, 1,3 MB),
  `ET-DATANORM_{Jahr}.zip` (Ersatzteile, 1,3 MB), dazu PDF-Preislisten. **Ohne Login** abrufbar.
- Partnerportal web.hargassner.at → Downloads: dieselben Datanorm-Dateien (2025, 2026), keine Rabattdateien.
- **Automatik:** jährlich per HTTP (Adresse aus Jahr ableiten oder aus der Mail lesen).

### KNV / NIBE Österreich

- KNV ist jetzt nibe.at. Mail „KNV Partnernet – Unterlagen aktualisiert“ (Jänner 2026): `NIBE_Datanorm_2026.zip`.
- Das Partnernet ist derzeit „vorübergehend nicht verfügbar“; Unterlagen gibt es auf Anfrage (marketing@nibe.at)
  in einem OneDrive-Ordner.
- **Automatik:** vorerst manuell (einmal im Jahr).

### Buderus

Buderus Partner Portal (Bosch, `buderus-at-home.thernovo.com`; Link „Fachkunden“ auf buderus.at) → Informationen →
**Dokumente & Downloads → „Datanorm 01/2027“**:

| Datei | Version |
|---|---|
| Datanorm **Gesamtkatalog Neuanlage** | V4 und V5, Datenstand 01/2027 |
| Datanorm **Änderungsdienst** (von 09/2026 auf 01/2027) | V4 und V5 |
| Datanorm **Sondernettopreisdatei** | V4 und V5, 01/2027 |
| Anleitung Datanorm und FAQ | PDF (2022) |

- Nur nach Login; Download über Links der Form `/downloads/{Bereich}?downloadId={ID}`.
- Daneben „Preisliste 09/2026“ (PDF) und „Ersatzteile – Preisgruppenblatt“.
- **Automatik:** Portal-Adapter; der Login läuft über das Bosch-Konto, das ist der aufwändigste Adapter.

### Weitere Funde aus den Mails

- 2024 Anfrage an Fröling, ob es eine Datanorm gibt (Antwort nicht im Export).
- Newsletter (Buderus, GC „Das Wichtigste vom Tage“, TAIFUN, ETU) enthalten keine Datanorm-Dateien.
