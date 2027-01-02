# Haustechnik Esterbauer – Angebote & Rechnungen

Web-App für Angebote und Rechnungen: Kunden, Positionen und Gruppen, PDF-Erzeugung, Lieferantenkataloge (Datanorm) und ein
optionaler KI-Assistent. Sie läuft mit Docker Compose auf einem eigenen Server; alle Daten liegen dort.

## Aufbau (pnpm-Monorepo)

| Ordner            | Inhalt                                                                           |
| ----------------- | -------------------------------------------------------------------------------- |
| `apps/app`        | Oberfläche (React, Vite)                                                         |
| `apps/api`        | REST-API und MCP-Server (Hono, Better Auth, PostgreSQL/Drizzle)                  |
| `apps/pdf`        | PDF-Dienst (Typst)                                                               |
| `apps/agent`      | KI-Assistent (Mastra, Mistral)                                                   |
| `apps/desktop`    | Desktop-App (Tauri), lädt die Oberfläche vom Server                              |
| `apps/web`        | **alte** App, Daten nur im Browser – siehe [Alte App ablösen](#alte-app-ablösen) |
| `packages/shared` | gemeinsames Datenmodell, Berechnungen, Nummernlogik                              |
| `deploy`          | Caddy (öffentlicher Zugang) und Sicherung für Docker Compose                     |

Hintergründe und Entscheidungen: [`docs/`](docs/), Details in den READMEs der Apps.

## Entwicklung

Ohne Docker, mit eingebetteter Datenbank und Testdaten. Benötigt Node 24, pnpm und für PDFs Typst 0.15.0:

```bash
pnpm install
pnpm --filter @hte/api seed:dev           # einmalig: Testdaten und Testbenutzer
pnpm dev:local                            # API        http://localhost:3300
pnpm dev:app                              # Oberfläche http://localhost:5173
PORT=3301 pnpm --filter @hte/pdf dev      # PDF-Dienst
pnpm dev:agent                            # KI-Assistent (ohne Schlüssel mit Testmodell)
```

Anmeldung und weitere Einstellungen: [`apps/app/README.md`](apps/app/README.md). Vor dem Commit: `pnpm lint`,
`pnpm typecheck`, `pnpm test`. Für die PDF-Tests braucht es zusätzlich `pdftotext` (poppler); lokal werden sie sonst
übersprungen, in der CI schlagen sie fehl.

## Server einrichten

Voraussetzungen: ein Linux-Server mit Docker und Compose-Plugin sowie eine (Sub-)Domain, deren DNS-Eintrag auf den Server
zeigt. Die Ports **80 und 443** müssen aus dem Internet erreichbar sein; das HTTPS-Zertifikat kommt automatisch.

1. **Code holen**

   ```bash
   git clone https://github.com/estallio/haustechnik-esterbauer-invoice-management.git
   cd haustechnik-esterbauer-invoice-management
   ```

2. **`.env` erzeugen** – mit zufälligen Passwörtern, die nicht angezeigt werden:

   ```bash
   docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/repo -w /repo node:24-slim node scripts/setup-env.mjs
   ```

3. **`.env` bearbeiten:**
   - `PUBLIC_ORIGIN=https://app.example.com` – die eigene Adresse, ohne Pfad und ohne `/` am Ende. Nur unter dieser Adresse
     funktioniert die Anmeldung.
   - Für den KI-Assistenten (optional): `MISTRAL_API_KEY=…` **und** `COMPOSE_PROFILES=assistant`.
   - `BACKUP_DIR=…` – Ordner für die Sicherungen, möglichst auf einer anderen Platte (Standard: `../haustechnik-backups`).

4. **Starten** (beim ersten Mal werden die Images gebaut):

   ```bash
   docker compose up -d --build --wait
   ```

5. **Ersten Benutzer anlegen** – er wird Administrator:

   ```bash
   docker compose exec api pnpm user:create --email name@example.com --name "Vorname Nachname"
   ```

   Weitere Benutzer genauso, für Administratoren mit `--role admin`. Eine Registrierung gibt es nicht.

6. **Zum ersten Mal anmelden:** Noch kann die App keine E-Mails verschicken, deshalb den 6-stelligen Code am Server erzeugen
   und auf der Anmeldeseite „Ich habe schon einen Code“ wählen:

   ```bash
   docker compose exec api pnpm user:code --email name@example.com
   ```

   Danach unter **Einstellungen**:
   - **Firma & Bank** ausfüllen – ohne sie entstehen keine PDFs.
   - **E-Mail** einrichten: ein eigenes Postfach für die App (Adresse, Passwort, Server für Postausgang und Posteingang).
     Darüber laufen Anmeldecodes, Angebote und Rechnungen an Kunden und die Datanorm-Mails der Lieferanten. Für den
     Postausgang Port **587** verwenden; viele Server-Anbieter (z. B. Hetzner Cloud) sperren 465 und 25. Beim Wechsel des
     E-Mail-Anbieters hier nur die Zugangsdaten tauschen.

7. **`.env` sicher aufbewahren**, z. B. im Passwortmanager. Sie ist in keiner Sicherung enthalten (siehe unten).

Funktioniert etwas nicht: `docker compose ps` zeigt den Zustand, `docker compose logs web api` die Meldungen.

**Benutzer verwalten:**

```bash
docker compose exec api pnpm user:code --email name@example.com                 # Code anzeigen, falls keine E-Mail ankommt
docker compose exec api pnpm user:create --update --email name@example.com --sign-out             # Gerät verloren: überall abmelden
docker compose exec api pnpm user:create --update --email name@example.com --new-email neu@example.com
docker compose exec api pnpm user:delete --email name@example.com --yes         # Zugang entfernen, Belege bleiben
```

`POSTGRES_PASSWORD` gilt ab dem ersten Start; eine spätere Änderung nur in der `.env` sperrt die API aus.

**Lokal ausprobieren** (ohne Domain und HTTPS): `PUBLIC_ORIGIN=http://localhost:8080`, `HTTP_PORT=8080`, `HTTPS_PORT=8443`,
`WEB_BIND=127.0.0.1`.

## Aktualisieren

```bash
docker compose run --rm backup now        # vorher sichern
git pull
docker compose up -d --build --wait       # Datenbank-Anpassungen laufen beim Start automatisch
```

Zurück zur vorigen Version: deren Code auschecken und die Sicherung von vorher wiederherstellen – eine ältere Version kann
mit der angepassten Datenbank nicht sicher arbeiten.

## Sichern und wiederherstellen

Der Dienst `backup` sichert täglich um 02:30 Uhr Datenbank und Dateien (Anhänge, ausgestellte PDFs) nach `BACKUP_DIR` und
behält 30 Tage (`BACKUP_TIME`, `BACKUP_KEEP_DAYS`). War der Server aus, holt er die Sicherung nach. Der Ordner enthält
Kundendaten und ist nur für root lesbar. Fällt die Sicherung länger als 26 Stunden aus oder scheitert die Kopie nach außen,
steht `backup` in `docker compose ps` auf `unhealthy`; eine Benachrichtigung gibt es nicht.

```bash
docker compose run --rm backup now        # sofort sichern
docker compose run --rm backup list       # vorhandene Sicherungen
```

**Zwei Dinge gehören zusätzlich an einen anderen Ort:**

- **Die Sicherungen selbst** – sonst sind sie bei einem Serverausfall mit verloren. Entweder den Ordner `BACKUP_DIR` von
  außen abholen oder das Skript `deploy/backup/hooks/after-backup.sh` anlegen, das nach jeder Sicherung läuft (Vorlage mit
  rsync/SSH: `after-backup.sh.example` im selben Ordner).
- **Die `.env`** – getrennt von den Sicherungen. Mit ihren Schlüsseln (`SUPPLIER_SECRET_KEY`, sonst `BETTER_AUTH_SECRET`)
  sind die Zugangsdaten der Lieferanten und des E-Mail-Kontos verschlüsselt. Ohne die alte `.env` lassen sich diese
  nicht mehr lesen und müssen neu eingegeben werden.

**Wiederherstellen** auf demselben Server:

```bash
docker compose stop api agent
docker compose run --rm backup list
docker compose run --rm backup restore 2026-01-31_023000
docker compose up -d
```

Die Sicherung wird vorher geprüft. Die bisherige Datenbank wird nur umbenannt, vorhandene Dateien bleiben liegen.

**Auf einem neuen Server:** Code holen, die alte `.env` und den Sicherungsordner dorthin kopieren (`BACKUP_DIR` anpassen),
dann `docker compose build`, `docker compose run --rm backup restore <Name>` und `docker compose up -d --wait`.
Die Code-Version muss mindestens so neu sein wie die Sicherung.

## Alte App ablösen

Die alte App (`apps/web`, starten mit `pnpm dev`) speichert **nur im jeweiligen Browser**: Jeder Browser auf jedem Computer
hat eigene Belege, auf dem Server liegt davon nichts. **Bevor `apps/web` entfernt oder Browserdaten gelöscht werden, in
jedem benutzten Browser exportieren:**

1. Alte App öffnen, **Exportieren** wählen, JSON-Datei aufbewahren. Das geht auch in der alten Desktop-App (v1.x).
2. In der neuen App als Administrator unter **Einstellungen → Import** einlesen, zuerst als Probelauf.
3. Belege und Nummern prüfen, erst danach die alte App aufgeben.
