//! Tauri commands that put a flowform-server room in the webview (M0-D spike).
//!
//! The session token stays in Rust: the webview asks to sign in and to open a
//! room, and receives only room events, including the raw Yjs update bytes
//! (v2) it applies to its own `Y.Doc` with `Y.applyUpdateV2`.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use super::auth::{self, SignInOptions};
use super::http::FlowformHttp;
use super::room::{self, Access, EndReason, RoomConfig, RoomEvent, RoomHandle, RoomStatus};
use super::SessionToken;

#[derive(Default)]
pub struct FlowformState {
    session: Mutex<Option<(FlowformHttp, SessionToken)>>,
    rooms: Mutex<HashMap<String, RoomHandle>>,
}

/// What the webview receives on a room's channel.
#[derive(Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RoomEventPayload {
    Status {
        status: String,
        detail: Option<String>,
    },
    Welcome {
        client_id: String,
        peers: usize,
    },
    /// `update` is a Yjs v2 update; JSON carries it as a byte array (a spike: M1
    /// should use a raw `InvokeResponseBody` channel).
    Synced {
        update: Vec<u8>,
    },
    Update {
        update: Vec<u8>,
    },
    Peer {
        change: &'static str,
        client_id: String,
    },
}

impl From<RoomEvent> for RoomEventPayload {
    fn from(ev: RoomEvent) -> Self {
        match ev {
            RoomEvent::Status(s) => {
                let (status, detail) = match s {
                    RoomStatus::Connecting => ("connecting", None),
                    RoomStatus::Syncing => ("syncing", None),
                    RoomStatus::Live => ("live", None),
                    RoomStatus::Reconnecting { delay, error } => (
                        "reconnecting",
                        Some(format!("in {} ms: {error}", delay.as_millis())),
                    ),
                    RoomStatus::Maintenance => ("maintenance", None),
                    RoomStatus::Ended(EndReason::Closed) => ("closed", None),
                    RoomStatus::Ended(EndReason::Gate(g)) => ("ended", Some(g.to_string())),
                };
                RoomEventPayload::Status {
                    status: status.into(),
                    detail,
                }
            }
            RoomEvent::Welcome {
                client_id, peers, ..
            } => RoomEventPayload::Welcome {
                client_id: client_id.to_string(),
                peers,
            },
            RoomEvent::Synced { update } => RoomEventPayload::Synced { update },
            RoomEvent::Update { update } => RoomEventPayload::Update { update },
            RoomEvent::PeerJoined { client_id } => peer("joined", client_id),
            RoomEvent::PeerPresence { client_id } => peer("presence", client_id),
            RoomEvent::PeerLeft { client_id } => peer("left", client_id),
        }
    }
}

fn peer(change: &'static str, client_id: uuid::Uuid) -> RoomEventPayload {
    RoomEventPayload::Peer {
        change,
        client_id: client_id.to_string(),
    }
}

/// Signs in to a flowform-server in the system browser. A person presses it.
#[tauri::command]
pub async fn flowform_sign_in(
    app: tauri::AppHandle,
    state: State<'_, FlowformState>,
    server: String,
    login_hint: Option<String>,
) -> Result<(), String> {
    let base = Url::parse(&server).map_err(|e| e.to_string())?;
    if !matches!(base.scheme(), "http" | "https") {
        return Err("server must be http(s)".into());
    }
    let http = FlowformHttp::new(base.clone()).map_err(|e| e.to_string())?;
    let options = SignInOptions {
        login_hint,
        timeout: None,
    };
    let token = auth::sign_in(&base, options, |start| async move {
        app.opener()
            .open_url(start.as_str(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?;
    *state.session.lock().unwrap() = Some((http, token));
    Ok(())
}

/// Opens a room read-only and streams its events to `channel`.
#[tauri::command]
pub async fn flowform_open_room(
    state: State<'_, FlowformState>,
    room: String,
    channel: Channel<RoomEventPayload>,
) -> Result<(), String> {
    if !flowform_protocol::valid_room_id(&room) {
        return Err("invalid room id".into());
    }
    let (http, token) = state
        .session
        .lock()
        .unwrap()
        .clone()
        .ok_or("sign in first")?;
    let (handle, mut events) = room::spawn(RoomConfig {
        http,
        room: room.clone(),
        token,
        access: Access::ReadOnly,
    });
    if let Some(old) = state.rooms.lock().unwrap().insert(room, handle) {
        old.close();
    }
    tokio::spawn(async move {
        while let Some(ev) = events.recv().await {
            if channel.send(ev.into()).is_err() {
                break;
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn flowform_close_room(state: State<'_, FlowformState>, room: String) {
    if let Some(handle) = state.rooms.lock().unwrap().remove(&room) {
        handle.close();
    }
}
