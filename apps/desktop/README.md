# Desktop-App (Tauri 2)

Schlanke Hülle um die Web-Oberfläche: Das Fenster lädt die App direkt vom Server. Jede neue Web-Version ist damit sofort
da, die Desktop-App selbst muss nur selten aktualisiert werden.

## Installieren (Windows 10/11)

1. In GitHub unter **Actions → desktop** den letzten erfolgreichen Lauf öffnen und das Artefakt `windows-installer`
   herunterladen (GitHub-Anmeldung nötig, 30 Tage verfügbar).
2. ZIP entpacken und `Haustechnik Esterbauer_…_x64-setup.exe` starten. Es sind keine Administratorrechte nötig; installiert
   wird nur für den angemeldeten Benutzer. Fehlt die WebView2-Laufzeit, lädt der Installer sie von Microsoft (Internet nötig).

**SmartScreen-Warnung:** Der Installer ist nicht signiert. Windows meldet daher „Der Computer wurde durch Windows geschützt“
und einen unbekannten Herausgeber. Stammt die Datei aus dem eigenen Actions-Lauf: **Weitere Informationen → Trotzdem
ausführen**. Ohne Warnung geht es nur mit einem Code-Signing-Zertifikat
([Tauri: Windows Code Signing](https://v2.tauri.app/distribute/sign/windows/)).

Neue Version: den neuen Installer einfach darüber installieren. Deinstallieren über die Windows-Einstellungen.

## Erster Start

Die App fragt nach der Adresse des Servers (dieselbe wie im Browser, z. B. `https://rechnung.beispiel.at`), prüft sie über
`GET /health` und merkt sie sich. `http://` ist nur für `localhost` erlaubt. Ändern: Menü **Datei → Server ändern …**
(macOS: Menü „Haustechnik Esterbauer“). Ist der Server nicht erreichbar, erscheint eine Seite mit „Erneut versuchen“ und
„Server ändern“.

**Voraussetzung am Server:** Der Reverse Proxy muss neben `/api`, `/mcp` und `/agent` auch `/health` an die API weiterleiten
(wie der Vite-Dev-Server). Sonst meldet die App „Unter dieser Adresse antwortet nicht die Rechnungsverwaltung“.

## Verhalten

- Die Web-Seite hat keinen Zugriff auf Tauri-Befehle; nur die mitgelieferte Einrichtungsseite darf ihre vier Befehle
  aufrufen (`src-tauri/capabilities/setup.json`).
- Das Fenster bleibt auf der Adresse des Servers. Andere Websites öffnen sich im Standardbrowser, andere Schemata
  (`file:`, `mailto:` …) werden abgelehnt.
- PDFs und Bilder, die im Browser einen neuen Tab öffnen, bekommen ein eigenes Fenster. Downloads landen im Ordner
  „Downloads“ und werden im Explorer/Finder angezeigt.
- Mikrofon: unter Windows für den eigenen Server ohne Rückfrage erlaubt, macOS fragt einmal.
- Ein zweiter Start holt die laufende App nach vorne; Größe und Position des Fensters bleiben erhalten.

## Bauen

- **Windows-Installer:** GitHub Actions, `.github/workflows/desktop.yml` – bei Änderungen in `apps/desktop` oder von Hand
  („Run workflow“).
- **Lokal:** braucht Rust über rustup (Version laut `src-tauri/rust-toolchain.toml`) und unter Windows die
  [Tauri-Voraussetzungen](https://v2.tauri.app/start/prerequisites/).

```sh
pnpm install
cd apps/desktop/src-tauri && cargo run        # starten
cargo test && cargo clippy --all-targets      # prüfen
pnpm --filter @hte/desktop desktop:build      # Installer (Windows) bzw. .app (macOS)
```

`pnpm -r build`, `test` und `typecheck` lassen dieses Paket aus, damit niemand sonst Rust braucht. Die Version steht in
`src-tauri/Cargo.toml`. Rust ist auf 1.88 festgelegt; Tauri 2.12 braucht 1.90, 2.13 braucht 1.92 – für ein Update zuerst
`rust-toolchain.toml` und `rust-version` anheben.

## Grenzen

- Kein Offline-Betrieb: Ohne Server keine App.
- Fällt der Server im laufenden Betrieb aus, zeigt **Neu laden** im Menü die Seite „nicht erreichbar“; F5 unter Windows zeigt
  die Fehlerseite der WebView.
- macOS: nur lokal gebaut und ad hoc signiert, nicht notarisiert.
- **Keine automatischen Updates.** Möglich wäre das
  [Updater-Plugin](https://v2.tauri.app/plugin/updater/): Es braucht ein eigenes Schlüsselpaar (privater Schlüssel als
  Actions-Secret) und eine öffentliche Adresse für `latest.json` und Installer, z. B. GitHub Releases. Das ersetzt kein
  Code-Signing.
