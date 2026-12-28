//! The windows: `setup` (bundled page), `main` (the server's web app) and `document-N` (PDFs and files of the server that
//! the web app opens in a new tab). `main` and `document-N` have no capability, so no IPC access.

use crate::{
    address::ServerAddress,
    navigation::{self, Navigation},
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
    thread,
    time::Duration,
};
use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry,
    webview::{DownloadEvent, NewWindowResponse},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

pub const MAIN: &str = "main";
pub const SETUP: &str = "setup";
pub const TITLE: &str = "Haustechnik Esterbauer";

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SetupMode {
    /// No address yet.
    #[default]
    First,
    /// The server did not answer at once; the page goes on trying.
    Connecting,
    Offline,
    /// "Server ändern …" in the menu.
    Change,
}

#[derive(Default)]
pub struct Shell {
    setup_mode: Mutex<SetupMode>,
    /// Origin shown in the main window.
    server: Mutex<Option<ServerAddress>>,
    documents: AtomicU32,
    /// Target files of running downloads (macOS does not report the path at the end).
    downloads: Mutex<HashMap<String, PathBuf>>,
}

pub fn setup_mode(app: &AppHandle) -> SetupMode {
    *app.state::<Shell>().setup_mode.lock().unwrap()
}

/// Called from the async runtime (never from a window event: creating windows there would block on Windows).
pub fn open_setup(app: &AppHandle, mode: SetupMode) {
    *app.state::<Shell>().setup_mode.lock().unwrap() = mode;
    let result = match app.get_webview_window(SETUP) {
        Some(window) => window.reload().and_then(|()| focus(&window)),
        None => WebviewWindowBuilder::new(app, SETUP, WebviewUrl::App("index.html".into()))
            .title(TITLE)
            .inner_size(520.0, 440.0)
            .resizable(false)
            .maximizable(false)
            .center()
            .on_navigation(is_bundled)
            .build()
            .map(|_| ()),
    };
    if let Err(e) = result {
        eprintln!("setup window: {e}");
    }
}

/// The setup window never leaves the bundled page (`tauri://localhost`, on Windows `http(s)://tauri.localhost`).
fn is_bundled(url: &Url) -> bool {
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    )
}

pub fn close_setup(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETUP) {
        let _ = window.close();
    }
}

pub fn focus_app(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETUP).or_else(|| app.get_webview_window(MAIN)) {
        let _ = window.unminimize();
        let _ = focus(&window);
    }
}

fn focus(window: &WebviewWindow) -> tauri::Result<()> {
    window.show()?;
    window.set_focus()
}

/// Shows the web app of this server: reloads the main window, or opens a new one if the server has changed.
pub async fn show_server(app: &AppHandle, server: &ServerAddress) -> tauri::Result<()> {
    let shown = app.state::<Shell>().server.lock().unwrap().clone();
    if let Some(window) = app.get_webview_window(MAIN) {
        if shown.as_ref() == Some(server) {
            window.reload()?;
            return focus(&window);
        }
        // The guards of a window belong to one server, so a new server gets a new window.
        for (label, window) in app.webview_windows() {
            if label != SETUP {
                window.destroy()?;
            }
        }
        for _ in 0..100 {
            if app.get_webview_window(MAIN).is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
    let builder = server_window(app, server, MAIN, server.url())
        .title(TITLE)
        .inner_size(1400.0, 900.0)
        .visible(false);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.menu(crate::menu::build(app)?);
    // The window-state plugin restores size and position while the window is still hidden.
    let window = builder.min_inner_size(900.0, 600.0).build()?;
    *app.state::<Shell>().server.lock().unwrap() = Some(server.clone());
    #[cfg(windows)]
    crate::permissions::install(&window, server.clone())?;
    focus(&window)
}

/// A PDF or file that the web app opens in a new tab. The session cookie is shared, so the address is enough.
fn open_document(app: AppHandle, server: ServerAddress, url: Url) {
    let number = app.state::<Shell>().documents.fetch_add(1, Ordering::Relaxed);
    tauri::async_runtime::spawn(async move {
        let result = server_window(&app, &server, &format!("document-{number}"), &url)
            .title(format!("Dokument – {TITLE}"))
            .inner_size(1000.0, 860.0)
            .on_document_title_changed(|window, title| {
                if !title.is_empty() {
                    let _ = window.set_title(&format!("{title} – {TITLE}"));
                }
            })
            .build();
        match result {
            #[cfg(windows)]
            Ok(window) => {
                if let Err(e) = crate::permissions::install(&window, server) {
                    eprintln!("permissions: {e}");
                }
            }
            #[cfg(not(windows))]
            Ok(_) => {}
            Err(e) => eprintln!("document window: {e}"),
        }
    });
}

/// A window for content of the server, with its guards for navigation, new windows and downloads.
fn server_window<'a>(
    app: &'a AppHandle,
    server: &ServerAddress,
    label: &str,
    url: &Url,
) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let on_navigation = server.clone();
    let on_new_window = (app.clone(), server.clone());
    let on_download = (server.clone(), url.clone());
    WebviewWindowBuilder::new(app, label, WebviewUrl::External(url.clone()))
        // Otherwise the web app receives no dropped files on Windows.
        .disable_drag_drop_handler()
        // Ctrl + mouse wheel / plus / minus as in the browser (on macOS this would need IPC access).
        .zoom_hotkeys_enabled(cfg!(windows))
        .on_navigation(move |target| match navigation::decide(&on_navigation, target) {
            Navigation::Stay => true,
            Navigation::Browser => {
                open_in_browser(target);
                false
            }
            Navigation::Refuse => false,
        })
        .on_new_window(move |target, _features| {
            let (app, server) = &on_new_window;
            match navigation::decide(server, &target) {
                // Only http(s): a `blob:` or `about:` address does not exist outside the page that created it.
                Navigation::Stay if matches!(target.scheme(), "http" | "https") => {
                    open_document(app.clone(), server.clone(), target);
                }
                Navigation::Browser => open_in_browser(&target),
                Navigation::Stay | Navigation::Refuse => {}
            }
            NewWindowResponse::Deny
        })
        .on_download(move |webview, event| {
            let (server, opened) = &on_download;
            let app = webview.app_handle();
            let downloads = &app.state::<Shell>().downloads;
            match event {
                DownloadEvent::Requested { url, destination } => {
                    if !navigation::may_download(server, &url) {
                        return false;
                    }
                    // The WebView has already chosen a free file name in the downloads folder.
                    downloads.lock().unwrap().insert(url.to_string(), destination.clone());
                }
                DownloadEvent::Finished { url, path, success } => {
                    let target = downloads.lock().unwrap().remove(url.as_str());
                    download_finished(app, path.or(target).filter(|_| success));
                    // A new window whose address turned out to be a download would stay empty.
                    if webview.label() != MAIN && url == *opened {
                        let _ = webview.window().close();
                    }
                }
                _ => {}
            }
            true
        })
}

/// The WebView shows no download bar here, so the file is shown in Explorer/Finder.
fn download_finished(app: &AppHandle, file: Option<PathBuf>) {
    match file {
        Some(file) => {
            thread::spawn(move || {
                if let Err(e) = tauri_plugin_opener::reveal_item_in_dir(&file) {
                    eprintln!("reveal: {e}");
                }
            });
        }
        None => app
            .dialog()
            .message("Die Datei konnte nicht heruntergeladen werden.")
            .title(TITLE)
            .kind(MessageDialogKind::Error)
            .show(|_| {}),
    }
}

/// Only called with http(s) addresses (see `navigation::decide`).
fn open_in_browser(url: &Url) {
    let url = url.to_string();
    thread::spawn(move || {
        if let Err(e) = tauri_plugin_opener::open_url(&url, None::<&str>) {
            eprintln!("browser: {e}");
        }
    });
}
