fn main() {
    // Declaring the commands puts them under the access control: only windows with a capability (the bundled setup page,
    // capabilities/setup.json) may call them.
    let commands = tauri_build::AppManifest::new().commands(&["setup_state", "connect", "retry", "cancel_setup"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("tauri-build failed");
}
