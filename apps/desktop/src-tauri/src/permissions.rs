//! WebView2 permission requests (Windows). On macOS the system asks once (`NSMicrophoneUsageDescription`).

use crate::{
    address::ServerAddress,
    navigation::{self, Permission},
};
use tauri::WebviewWindow;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PERMISSION_STATE_DENY,
    },
    PermissionRequestedEventHandler, take_pwstr,
};
use windows::core::PWSTR;

pub fn install(window: &WebviewWindow, server: ServerAddress) -> tauri::Result<()> {
    window.with_webview(move |webview| {
        let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            let mut uri = PWSTR::null();
            // SAFETY: called by WebView2 on the UI thread with valid arguments; `take_pwstr` frees the string.
            let uri = unsafe {
                args.PermissionKind(&mut kind)?;
                args.Uri(&mut uri)?;
                take_pwstr(uri)
            };
            let state = match navigation::permission(&server, &uri, kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE) {
                Permission::Allow => COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                Permission::Deny => COREWEBVIEW2_PERMISSION_STATE_DENY,
                Permission::Ask => return Ok(()),
            };
            unsafe { args.SetState(state) }
        }));
        let mut token = Default::default();
        // SAFETY: `with_webview` runs on the UI thread, where the controller lives.
        let result = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.add_PermissionRequested(&handler, &mut token))
        };
        if let Err(e) = result {
            // WebView2 then shows its own prompt.
            eprintln!("permission handler: {e}");
        }
    })
}
