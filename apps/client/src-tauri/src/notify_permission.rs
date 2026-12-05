//! ChatForm's desktop notifications on Windows (chat/notify.ts, lib.rs `on_permission_request`).
//!
//! Before the window answered the web Notification API itself, WebView2 refused the question with no
//! prompt and saved that refusal in the profile, where it outlives the fix: the browser then answers from
//! it and never asks the window again. At launch this forgets a saved *refusal* of notifications for the
//! window's own page only, so the next press of Turn on (ChatForm's first-run card, Settings → General) is
//! asked afresh. It never grants anything, and an allow already given is kept.

use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, ICoreWebView2Profile4, ICoreWebView2_13, COREWEBVIEW2_PERMISSION_KIND,
    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_STATE, COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
    COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::{CoTaskMemPWSTR, GetNonDefaultPermissionSettingsCompletedHandler, SetPermissionStateCompletedHandler};
use windows_core::{Interface, HSTRING, PWSTR};

/// `origin` is the window's own page, e.g. `http://localhost:31440`
pub fn forget_refused(win: &tauri::WebviewWindow, origin: String) {
    let _ = win.with_webview(move |wv| {
        if let Err(e) = unsafe { forget(wv.controller(), origin) } {
            eprintln!("[notifications] couldn't read the webview's saved permissions: {e}");
        }
    });
}

unsafe fn forget(controller: ICoreWebView2Controller, origin: String) -> windows_core::Result<()> {
    let core: ICoreWebView2_13 = controller.CoreWebView2()?.cast()?;
    let profile: ICoreWebView2Profile4 = core.Profile()?.cast()?;
    let setter = profile.clone();
    profile.GetNonDefaultPermissionSettings(&GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(
        move |done, list| {
            done?;
            let Some(list) = list else { return Ok(()) };
            let mut count = 0u32;
            list.Count(&mut count)?;
            for i in 0..count {
                let setting = list.GetValueAtIndex(i)?;
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                setting.PermissionKind(&mut kind)?;
                let mut state = COREWEBVIEW2_PERMISSION_STATE::default();
                setting.PermissionState(&mut state)?;
                if kind != COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS || state != COREWEBVIEW2_PERMISSION_STATE_DENY {
                    continue;
                }
                let mut raw = PWSTR::null();
                setting.PermissionOrigin(&mut raw)?;
                let saved = CoTaskMemPWSTR::from(raw).to_string();
                if saved.trim_end_matches('/') != origin {
                    continue;
                }
                setter.SetPermissionState(
                    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
                    &HSTRING::from(saved.as_str()),
                    COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
                    &SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(()))),
                )?;
            }
            Ok(())
        },
    )))
}
