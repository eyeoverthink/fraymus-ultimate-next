fn main() {
    // The app's own commands are listed, so only a capability may grant them (capabilities/connect.json
    // grants them to the local connect page only; your box's pages get none).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["connect", "saved_box", "forget_box"])),
    )
    .expect("failed to run tauri-build");
}
