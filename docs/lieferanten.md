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
| **GC Wagner** (GC-Gruppe) | Großhandel | ❓ | ❓ | ❓ (laut GC-Gruppe Datanorm 4.0, dazu IDS 2.5, OMD, BMEcat) | ❓ | ❓ | Portal prüfen |
| **Holter** | Großhandel | Wels | HOLTER Online | ❓ | ❓ | ❓ | Portal prüfen |
| **IMPEX** | Großhandel | Steyr | [impex.at](https://www.impex.at) | ✅ öffentlich unter [impex.at/downloads](https://www.impex.at/downloads/): Vollstand und Änderungen als ZIP, Datanorm 4.0, CP850 | ❓ | **HTTP** (ohne Login) | Testdaten importiert (723.531 Artikel) |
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
