//! The Tauri commands: thin wrappers over [`FlowformService`] (the e2e harness wraps the
//! same service). The webview names the server on every call; the session token never
//! crosses into it. Errors reach the page as `ShellError` objects (`{ kind, ... }`).
//!
//! Room events arrive on one raw-bytes channel (`Channel<InvokeResponseBody>`): each message
//! is an ArrayBuffer whose first byte says what follows (`service::frame`).

use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;
use url::Url;

use super::chat::{ChatAnswer, ChatCall};
use super::http::{Me, RoomSummary};
use super::keychain::{SessionKeychain, TokenStore};
use super::service::{FlowformService, ShellError, SignInPoll, SignInStart, SignedOut};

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

/// Opens a room read-only and streams its frames to `channel` as raw bytes.
#[tauri::command]
pub fn flowform_open_room(
    state: State<'_, FlowformState>,
    server: String,
    room: String,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), ShellError> {
    state
        .0
        .open_room(&server_url(&server)?, &room, move |bytes| {
            channel.send(InvokeResponseBody::Raw(bytes)).is_ok()
        })
}

#[tauri::command]
pub fn flowform_close_room(state: State<'_, FlowformState>, room: String) {
    state.0.close_room(&room);
}

/// A messaging call (`chat::allowed` routes only): the server's status and JSON, whatever the
/// status; the bearer is added on this side.
#[tauri::command]
pub async fn flowform_chat_call(
    state: State<'_, FlowformState>,
    server: String,
    call: ChatCall,
) -> Result<ChatAnswer, ShellError> {
    state.0.chat_call(&server_url(&server)?, &call).await
}

/// Opens the `/ws/me` socket and streams its frames (JSON strings) to `channel`.
#[tauri::command]
pub fn flowform_chat_open(
    state: State<'_, FlowformState>,
    server: String,
    channel: Channel<String>,
) -> Result<(), ShellError> {
    state
        .0
        .open_chat_socket(&server_url(&server)?, move |frame| {
            channel.send(frame).is_ok()
        })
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
