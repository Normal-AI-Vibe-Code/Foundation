//! The Tauri commands: thin wrappers over [`FlowformService`] (the e2e harness wraps the
//! same service). The webview names the server on every call; the session token never
//! crosses into it. Errors reach the page as `ShellError` objects (`{ kind, ... }`).
//!
//! Room events arrive on one raw-bytes channel (`Channel<InvokeResponseBody>`): each message
//! is an ArrayBuffer whose first byte says what follows (`service::frame`).

use std::sync::Arc;

use std::path::PathBuf;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use url::Url;

use super::chat::{ChatAnswer, ChatCall};
use super::chatlog;
use super::http::{Me, PresignedUrl, RoomSummary};
use super::keychain::{SessionKeychain, TokenStore};
use super::service::{
    FlowformService, Reachability, ShellError, SignInPoll, SignInStart, SignedOut,
};

pub struct FlowformState(pub Arc<FlowformService>);

impl FlowformState {
    pub fn new(store: Arc<dyn TokenStore>) -> Self {
        Self(Arc::new(FlowformService::new(SessionKeychain::new(store))))
    }
}

fn server_url(server: &str) -> Result<Url, ShellError> {
    super::parse_server(server).map_err(|message| ShellError::Invalid { message })
}

/// Starts a sign-in on `server`; the page opens the returned address in the system browser
/// and polls. A person presses Connect for it.
#[tauri::command]
pub async fn flowform_sign_in_begin(
    state: State<'_, FlowformState>,
    server: String,
    login_hint: Option<String>,
) -> Result<SignInStart, ShellError> {
    state
        .0
        .sign_in_begin(&server_url(&server)?, login_hint)
        .await
}

#[tauri::command]
pub fn flowform_sign_in_poll(state: State<'_, FlowformState>, poll: String) -> SignInPoll {
    state.0.sign_in_poll(&poll)
}

#[tauri::command]
pub fn flowform_sign_in_cancel(state: State<'_, FlowformState>) {
    state.0.sign_in_cancel();
}

/// Session restore: the profile (`/auth/me`) for the session kept for `server`, or null.
#[tauri::command]
pub async fn flowform_session(
    state: State<'_, FlowformState>,
    server: String,
) -> Result<Option<Me>, ShellError> {
    state.0.session(&server_url(&server)?).await
}

/// `GET /rooms`: the board list.
#[tauri::command]
pub async fn flowform_list_rooms(
    state: State<'_, FlowformState>,
    server: String,
) -> Result<Vec<RoomSummary>, ShellError> {
    state.0.rooms(&server_url(&server)?).await
}

/// Sign-out: `POST /auth/logout`, and the keychain entry goes.
#[tauri::command]
pub async fn flowform_sign_out(
    state: State<'_, FlowformState>,
    server: String,
) -> Result<SignedOut, ShellError> {
    state.0.sign_out(&server_url(&server)?).await
}

/// Opens a room as a read-only board and streams its frames to `channel` as raw bytes.
/// `display_name` is what other people in the room see. Async so that it runs on Tauri's Tokio
/// runtime: the room's session is a Tokio task, and a sync command runs on the main thread,
/// outside any runtime (where `tokio::spawn` panics).
#[tauri::command]
pub async fn flowform_open_room(
    state: State<'_, FlowformState>,
    server: String,
    room: String,
    display_name: Option<String>,
    channel: Channel<InvokeResponseBody>,
) -> Result<u64, ShellError> {
    state
        .0
        .open_room(&server_url(&server)?, &room, display_name, move |bytes| {
            channel.send(InvokeResponseBody::Raw(bytes)).is_ok()
        })
}

/// A board's `flowform-media:<key>` source as a presigned URL.
#[tauri::command]
pub async fn flowform_media_url(
    state: State<'_, FlowformState>,
    server: String,
    key: String,
) -> Result<PresignedUrl, ShellError> {
    state.0.media_url(&server_url(&server)?, &key).await
}

/// A file panel's file as a presigned URL (`role`: source, display, thumbnail or playback).
#[tauri::command]
pub async fn flowform_asset_url(
    state: State<'_, FlowformState>,
    server: String,
    room: String,
    file_id: String,
    role: String,
) -> Result<PresignedUrl, ShellError> {
    state
        .0
        .asset_url(&server_url(&server)?, &room, &file_id, &role)
        .await
}

/// Whether the server answers (the server panel's "can't reach" state).
#[tauri::command]
pub async fn flowform_ping(
    state: State<'_, FlowformState>,
    server: String,
) -> Result<Reachability, ShellError> {
    state.0.ping(&server_url(&server)?).await
}

#[tauri::command]
pub fn flowform_close_room(state: State<'_, FlowformState>, stream: u64) {
    state.0.close_room(stream);
}

/// The messages diagnostic log's folder (`~/Library/Logs/<bundle id>/` on macOS).
fn log_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_log_dir().ok()
}

fn host(server: &Url) -> String {
    server.host_str().unwrap_or("?").to_string()
}

/// A messaging call (`chat::allowed` routes only): the server's status and JSON, whatever the
/// status; the bearer is added on this side. Each call is a line in `chat.log` (route, status,
/// shape: never content).
#[tauri::command]
pub async fn flowform_chat_call(
    app: AppHandle,
    state: State<'_, FlowformState>,
    server: String,
    call: ChatCall,
) -> Result<ChatAnswer, ShellError> {
    let url = server_url(&server)?;
    let started = std::time::Instant::now();
    let answer = state.0.chat_call(&url, &call).await;
    if let Some(dir) = log_dir(&app) {
        let what = match &answer {
            Ok(a) => format!("{} {}", a.status, chatlog::shape(&a.body)),
            Err(e) => format!("error {}", serde_json::to_string(e).unwrap_or_default()),
        };
        chatlog::append(
            &dir,
            &format!(
                "call {} {} {} -> {what} ({} ms)",
                host(&url),
                call.method,
                chatlog::route(&call.path),
                started.elapsed().as_millis()
            ),
        );
    }
    answer
}

/// The adapter's own diagnostic line (counts after mapping, why something was left out).
#[tauri::command]
pub fn flowform_chat_log(app: AppHandle, line: String) {
    if let Some(dir) = log_dir(&app) {
        chatlog::append(&dir, &format!("page {line}"));
    }
}

/// Opens the `/ws/me` socket and streams its frames (JSON strings) to `channel`. Its status
/// changes and event types go to `chat.log`. Async so that it runs on Tauri's Tokio runtime (the
/// socket is a Tokio task; a sync command runs on the main thread, where `tokio::spawn` panics).
#[tauri::command]
pub async fn flowform_chat_open(
    app: AppHandle,
    state: State<'_, FlowformState>,
    server: String,
    channel: Channel<String>,
) -> Result<(), ShellError> {
    let url = server_url(&server)?;
    let dir = log_dir(&app);
    let who = host(&url);
    if let Some(d) = &dir {
        chatlog::append(d, &format!("socket {who} open"));
    }
    let opened = state.0.open_chat_socket(&url, move |frame| {
        if let Some(d) = &dir {
            let v: serde_json::Value = serde_json::from_str(&frame).unwrap_or_default();
            let t = v.get("type").and_then(|t| t.as_str()).unwrap_or("?");
            let line = if t == "_status" {
                format!(
                    "socket {who} {} {}",
                    v.get("status").and_then(|s| s.as_str()).unwrap_or("?"),
                    v.get("detail").and_then(|s| s.as_str()).unwrap_or("")
                )
            } else {
                format!(
                    "socket {who} event {}",
                    t.chars().take(40).collect::<String>()
                )
            };
            chatlog::append(d, &line);
        }
        channel.send(frame).is_ok()
    });
    if let (Err(e), Some(d)) = (&opened, log_dir(&app)) {
        chatlog::append(
            &d,
            &format!(
                "socket {} not opened: {}",
                host(&url),
                serde_json::to_string(e).unwrap_or_default()
            ),
        );
    }
    opened
}

/// A typing frame on the messages socket.
#[tauri::command]
pub fn flowform_chat_send(
    state: State<'_, FlowformState>,
    frame: serde_json::Value,
) -> Result<(), ShellError> {
    state.0.chat_socket_send(&frame)
}

#[tauri::command]
pub fn flowform_chat_close(state: State<'_, FlowformState>) {
    state.0.close_chat_socket();
}
