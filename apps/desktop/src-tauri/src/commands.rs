//! Commands of the bundled setup page. Only that window has the capability to call them (capabilities/setup.json).
//! They are async: creating windows in a synchronous command would block on Windows.

use crate::{
    address::ServerAddress,
    health, store,
    windows::{self, SetupMode},
};
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupState {
    mode: SetupMode,
    address: Option<String>,
    can_cancel: bool,
}

fn stored(app: &AppHandle) -> Option<ServerAddress> {
    store::load(&app.path().app_config_dir().ok()?)
}

#[tauri::command]
pub async fn setup_state(app: AppHandle) -> SetupState {
    SetupState {
        mode: windows::setup_mode(&app),
        address: stored(&app).map(|server| server.to_string()),
        can_cancel: app.get_webview_window(windows::MAIN).is_some(),
    }
}

/// Checks the address, stores it and opens the web app.
#[tauri::command]
pub async fn connect(app: AppHandle, address: String) -> Result<(), String> {
    let server = ServerAddress::parse(&address).map_err(|e| e.to_string())?;
    health::check(&server, TIMEOUT).await.map_err(|e| e.to_string())?;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    store::save(&dir, &server).map_err(|e| format!("Die Adresse konnte nicht gespeichert werden: {e}"))?;
    open(&app, &server).await
}

/// Tries the stored address again.
#[tauri::command]
pub async fn retry(app: AppHandle) -> Result<(), String> {
    let server = stored(&app).ok_or("Es ist keine Adresse gespeichert.")?;
    health::check(&server, TIMEOUT).await.map_err(|e| e.to_string())?;
    open(&app, &server).await
}

#[tauri::command]
pub async fn cancel_setup(app: AppHandle) {
    // Without the web app's window this would quit the app.
    if app.get_webview_window(windows::MAIN).is_some() {
        windows::close_setup(&app);
    }
}

async fn open(app: &AppHandle, server: &ServerAddress) -> Result<(), String> {
    windows::show_server(app, server)
        .await
        .map_err(|e| format!("Das Fenster konnte nicht geöffnet werden: {e}"))?;
    windows::close_setup(app);
    Ok(())
}

/// At startup: the web app at once if the server answers quickly, otherwise the setup page (which goes on trying).
pub async fn start(app: AppHandle) {
    let mode = match stored(&app) {
        None => SetupMode::First,
        Some(server) => match health::check(&server, Duration::from_millis(1500)).await {
            Ok(()) => match windows::show_server(&app, &server).await {
                Ok(()) => return,
                Err(e) => {
                    eprintln!("main window: {e}");
                    SetupMode::Offline
                }
            },
            Err(health::HealthError::Timeout) => SetupMode::Connecting,
            Err(_) => SetupMode::Offline,
        },
    };
    windows::open_setup(&app, mode);
}

/// Menu "Neu laden": reloads the web app, or shows the "not reachable" page (the main window stays open behind it).
pub async fn reload(app: AppHandle) {
    let Some(server) = stored(&app) else {
        return windows::open_setup(&app, SetupMode::First);
    };
    match health::check(&server, TIMEOUT).await {
        Ok(()) => {
            if let Err(e) = windows::show_server(&app, &server).await {
                eprintln!("reload: {e}");
            }
        }
        Err(_) => windows::open_setup(&app, SetupMode::Offline),
    }
}
