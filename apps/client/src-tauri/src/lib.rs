//! Foundation's desktop shell.
//!
//! The window shows the built frontend from Tauri's own scheme (`frontendDist`; in `tauri dev`,
//! the Vite dev server on :1430). There is no Foundation server in or beside the app any more:
//! the app talks only to **flowform-server** (production, or a developer's local one), and every
//! request and socket to it goes from Rust (`flowform/`), because the server sends no CORS headers
//! and the session token never enters the webview.

pub mod flowform;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // a second launch shows the open window
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        // TODO(updates, after the flowform-server migration): updates are off. The feed this app
        // used (joshleong/Foundation's `latest.json`) is the Node-sidecar line (0.3.77), and
        // installing it would replace this app. They come back pointed at our own repo's feed
        // (Normal-AI-Vibe-Code/Foundation, M10 release plumbing): add `tauri-plugin-updater` and
        // `tauri-plugin-process` back, register them here, restore `plugins.updater` in
        // tauri.conf.json and the `updater:*` / `process:allow-restart` permissions, and set
        // `UPDATES_ON` in src/update/updater.ts.
        // flowform-server: sign-in, the session (token in the OS keychain), rooms
        .manage(flowform::commands::FlowformState::new(
            flowform::keychain::shared_os_store(),
        ))
        .invoke_handler(tauri::generate_handler![
            flowform::commands::flowform_sign_in_begin,
            flowform::commands::flowform_sign_in_poll,
            flowform::commands::flowform_sign_in_cancel,
            flowform::commands::flowform_session,
            flowform::commands::flowform_list_rooms,
            flowform::commands::flowform_sign_out,
            flowform::commands::flowform_open_room,
            flowform::commands::flowform_close_room,
            flowform::commands::flowform_chat_call,
            flowform::commands::flowform_chat_log,
            flowform::commands::flowform_chat_open,
            flowform::commands::flowform_chat_send,
            flowform::commands::flowform_chat_close,
            flowform::commands::flowform_media_url,
            flowform::commands::flowform_asset_url,
            flowform::commands::flowform_ping
        ])
        .setup(|app| {
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Foundation Beta")
                .inner_size(1440.0, 900.0)
                .min_inner_size(960.0, 600.0)
                .center()
                // files dropped on the window go to the page (uploads), not to Tauri
                .disable_drag_drop_handler();
            // The page's top bar is the title bar: the fold, the tabs and the tools share one line
            // with minimize, maximize and close, which the page draws (shell/WindowControls.tsx).
            #[cfg(not(target_os = "macos"))]
            let win = win.decorations(false);
            // a Mac keeps its own lights, laid over the bar's left end
            #[cfg(target_os = "macos")]
            let win = win
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
            win.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Foundation");
}

#[cfg(test)]
mod command_permissions {
    /// The commands `run` hands to Tauri, read from this file.
    fn handled() -> Vec<String> {
        let src = include_str!("lib.rs");
        let start = src.find("generate_handler![").expect("a handler list");
        let end = start + src[start..].find(']').unwrap();
        src[start..end]
            .split("::")
            .filter_map(|s| s.split(|c: char| !(c.is_alphanumeric() || c == '_')).next())
            .filter(|s| s.starts_with("flowform_"))
            .map(str::to_owned)
            .collect()
    }

    /// A command missing from build.rs's manifest or the window's capability is refused in the
    /// real app ("… not allowed. Command not found") while every test that calls it directly passes:
    /// this is what kept ChatForm empty in the first preview build.
    #[test]
    fn every_command_is_in_the_manifest_and_granted() {
        let build = include_str!("../build.rs");
        let caps = include_str!("../capabilities/default.json");
        let cmds = handled();
        assert!(cmds.len() >= 13, "{cmds:?}");
        for c in cmds {
            assert!(build.contains(&format!("\"{c}\"")), "{c} is not in build.rs's app manifest");
            let perm = format!("\"allow-{}\"", c.replace('_', "-"));
            assert!(caps.contains(&perm), "{c} is not granted in capabilities/default.json ({perm})");
        }
    }
}
