fn main() {
    // The app's own commands (src/flowform/commands.rs). Each needs a permission the window's
    // capability grants (capabilities/default.json).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "flowform_sign_in_begin",
            "flowform_sign_in_poll",
            "flowform_sign_in_cancel",
            "flowform_session",
            "flowform_list_rooms",
            "flowform_sign_out",
            "flowform_open_room",
            "flowform_close_room",
            "flowform_media_url",
            "flowform_asset_url",
            "flowform_ping",
        ]),
    ))
    .expect("failed to run tauri-build");
}
