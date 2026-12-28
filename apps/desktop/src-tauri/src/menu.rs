//! Menu: on Windows in the main window, on macOS the menu bar (which also provides copy and paste).

use crate::{commands, windows, windows::SetupMode};
use tauri::{
    AppHandle, Wry,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
};

const RELOAD: &str = "reload";
const CHANGE_SERVER: &str = "change-server";

#[cfg(not(target_os = "macos"))]
pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let reload = MenuItem::with_id(app, RELOAD, "Neu laden", true, None::<&str>)?;
    let server = MenuItem::with_id(app, CHANGE_SERVER, "Server ändern …", true, None::<&str>)?;
    let quit = PredefinedMenuItem::quit(app, Some("Beenden"))?;
    let separator = PredefinedMenuItem::separator(app)?;
    Menu::with_items(
        app,
        &[&Submenu::with_items(
            app,
            "Datei",
            true,
            &[&reload, &server, &separator, &quit],
        )?],
    )
}

#[cfg(target_os = "macos")]
pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let separator = || PredefinedMenuItem::separator(app);
    let name = windows::TITLE;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                name,
                true,
                &[
                    &PredefinedMenuItem::about(app, Some(&format!("Über {name}")), None)?,
                    &separator()?,
                    &MenuItem::with_id(app, CHANGE_SERVER, "Server ändern …", true, None::<&str>)?,
                    &separator()?,
                    &PredefinedMenuItem::hide(app, Some(&format!("{name} ausblenden")))?,
                    &PredefinedMenuItem::hide_others(app, Some("Andere ausblenden"))?,
                    &separator()?,
                    &PredefinedMenuItem::quit(app, Some(&format!("{name} beenden")))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Bearbeiten",
                true,
                &[
                    &PredefinedMenuItem::undo(app, Some("Widerrufen"))?,
                    &PredefinedMenuItem::redo(app, Some("Wiederholen"))?,
                    &separator()?,
                    &PredefinedMenuItem::cut(app, Some("Ausschneiden"))?,
                    &PredefinedMenuItem::copy(app, Some("Kopieren"))?,
                    &PredefinedMenuItem::paste(app, Some("Einsetzen"))?,
                    &PredefinedMenuItem::select_all(app, Some("Alles auswählen"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Fenster",
                true,
                &[
                    &MenuItem::with_id(app, RELOAD, "Neu laden", true, Some("Cmd+R"))?,
                    &PredefinedMenuItem::minimize(app, Some("Im Dock ablegen"))?,
                    &PredefinedMenuItem::fullscreen(app, Some("Vollbild"))?,
                    &PredefinedMenuItem::close_window(app, Some("Fenster schließen"))?,
                ],
            )?,
        ],
    )
}

pub fn on_event(app: &AppHandle, event: MenuEvent) {
    let app = app.clone();
    match event.id().as_ref() {
        RELOAD => {
            tauri::async_runtime::spawn(commands::reload(app));
        }
        CHANGE_SERVER => {
            tauri::async_runtime::spawn(async move { windows::open_setup(&app, SetupMode::Change) });
        }
        _ => {}
    }
}
