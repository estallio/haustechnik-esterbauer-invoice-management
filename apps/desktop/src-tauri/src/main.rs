//! Desktop app: a thin shell around the web app of the invoice server (see README.md).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod address;
mod commands;
mod health;
mod menu;
mod navigation;
#[cfg(windows)]
mod permissions;
mod store;
mod windows;

use tauri_plugin_window_state::StateFlags;

fn main() {
    let builder = tauri::Builder::default()
        // Must be the first plugin: a second start only brings the running app to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            windows::focus_app(app)
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .with_filter(|label| label == windows::MAIN)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .manage(windows::Shell::default())
        .invoke_handler(tauri::generate_handler![
            commands::setup_state,
            commands::connect,
            commands::retry,
            commands::cancel_setup
        ])
        .on_menu_event(menu::on_event)
        .setup(|app| {
            tauri::async_runtime::spawn(commands::start(app.handle().clone()));
            Ok(())
        });
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build);

    builder
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
