//! The signed-in shell, as one service: sign-in, session restore, `/auth/me`, `GET /rooms`,
//! sign-out, room sockets and messages (`chat.rs`), for whichever flowform-server the webview has chosen.
//!
//! The Tauri commands (`commands.rs`) and the e2e harness (`examples/flowform_harness.rs`)
//! both call this, so the e2e runs the same code the app does. The session token never
//! leaves it: the webview gets the profile, the rooms, states and room bytes.
//!
//! Every call names its server (an origin). Tokens are kept per server, in memory and in the
//! keychain ([`SessionKeychain`]), and only ever sent to the server that issued them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::oneshot;
use url::Url;
use uuid::Uuid;

use super::auth::{self, SignInError, SignInOptions, SIGN_IN_TIMEOUT};
use super::chat::{self, ChatAnswer, ChatCall, ChatSocketHandle};
use super::http::{FlowformHttp, Gate, HttpError, Me, PresignedUrl, RoomSummary};
use super::keychain::{account_for, KeychainError, SessionKeychain};
use super::room::{self, EndReason, Peer, RoomConfig, RoomEvent, RoomHandle, RoomStatus};
use super::SessionToken;

/// What a call can come back with besides its answer. The webview turns each into a state:
/// `updateRequired` → the update card, `maintenance` → the maintenance notice, `signedOut` →
/// the sign-in page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ShellError {
    #[error("this app is older than the server accepts (minimum {min:?})")]
    UpdateRequired { min: Option<String> },
    #[error("the server is in maintenance")]
    Maintenance,
    #[error("signed out")]
    SignedOut,
    #[error("can't reach the server: {message}")]
    Unreachable { message: String },
    #[error("the server refused ({status})")]
    Refused { status: u16 },
    #[error("{message}")]
    Invalid { message: String },
    #[error("sign-in failed: {message}")]
    SignInFailed { message: String },
    #[error("keychain: {message}")]
    Keychain { message: String },
}

impl From<HttpError> for ShellError {
    fn from(e: HttpError) -> Self {
        match e {
            HttpError::Gate(Gate::UpdateRequired { min }) => ShellError::UpdateRequired { min },
            HttpError::Gate(Gate::Maintenance) => ShellError::Maintenance,
            HttpError::Gate(Gate::SessionRejected) => ShellError::SignedOut,
            HttpError::Gate(Gate::RoomUnavailable(status)) | HttpError::Status(status) => {
                ShellError::Refused { status }
            }
            HttpError::Transport(e) => ShellError::Unreachable {
                message: e.to_string(),
            },
        }
    }
}

impl From<KeychainError> for ShellError {
    fn from(e: KeychainError) -> Self {
        ShellError::Keychain { message: e.0 }
    }
}

impl From<Gate> for ShellError {
    fn from(g: Gate) -> Self {
        HttpError::Gate(g).into()
    }
}

/// `flowform_sign_in_begin`: the address to open in the browser and the handle to poll.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignInStart {
    pub url: String,
    pub poll: String,
    pub expires_in: u64,
}

/// `flowform_sign_in_poll`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SignInPoll {
    Pending,
    Ok { user: Me },
    Error { error: ShellError },
}

/// `flowform_sign_out`: whether the server confirmed it forgot the session. The device forgets
/// it either way.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignedOut {
    pub server_confirmed: bool,
}

struct PendingSignIn {
    poll: String,
    result: Arc<Mutex<SignInPoll>>,
    task: tokio::task::JoinHandle<()>,
}

/// Tokens in memory by server origin (the keychain is read once per server per launch).
type Tokens = Arc<Mutex<HashMap<String, SessionToken>>>;

pub struct FlowformService {
    keychain: SessionKeychain,
    tokens: Tokens,
    clients: Mutex<HashMap<String, FlowformHttp>>,
    sign_in: Mutex<Option<PendingSignIn>>,
    /// open room streams by their id (one per `open_room`): closing one never closes another
    /// opened on the same room after it
    rooms: Mutex<HashMap<u64, RoomHandle>>,
    next_stream: std::sync::atomic::AtomicU64,
    chat_socket: Mutex<Option<ChatSocketHandle>>,
    sign_in_timeout: Duration,
}

impl FlowformService {
    pub fn new(keychain: SessionKeychain) -> Self {
        Self {
            keychain,
            tokens: Arc::default(),
            clients: Mutex::default(),
            sign_in: Mutex::default(),
            rooms: Mutex::default(),
            chat_socket: Mutex::default(),
            next_stream: std::sync::atomic::AtomicU64::new(1),
            sign_in_timeout: SIGN_IN_TIMEOUT,
        }
    }

    /// Tests: a shorter sign-in window.
    pub fn with_sign_in_timeout(mut self, timeout: Duration) -> Self {
        self.sign_in_timeout = timeout;
        self
    }

    fn http(&self, server: &Url) -> Result<FlowformHttp, ShellError> {
        let key = account_for(server);
        let mut clients = self.clients.lock().unwrap();
        if let Some(c) = clients.get(&key) {
            return Ok(c.clone());
        }
        let client = FlowformHttp::new(server.clone()).map_err(|e| ShellError::Invalid {
            message: e.to_string(),
        })?;
        clients.insert(key, client.clone());
        Ok(client)
    }

    /// The token for `server`: memory, else the keychain.
    fn token(&self, server: &Url) -> Result<Option<SessionToken>, ShellError> {
        let key = account_for(server);
        if let Some(t) = self.tokens.lock().unwrap().get(&key) {
            return Ok(Some(*t));
        }
        let loaded = self.keychain.load(server)?;
        if let Some(t) = loaded {
            self.tokens.lock().unwrap().insert(key, t);
        }
        Ok(loaded)
    }

    /// The device forgets the session for `server` (memory and keychain).
    fn forget(&self, server: &Url) -> Result<(), ShellError> {
        self.tokens.lock().unwrap().remove(&account_for(server));
        self.keychain.forget(server)?;
        Ok(())
    }

    /// A call answered 401: the session is over, so the device forgets it.
    fn rejected(&self, server: &Url, e: HttpError) -> ShellError {
        let e = ShellError::from(e);
        if e == ShellError::SignedOut {
            let _ = self.forget(server);
        }
        e
    }

    /// Session restore: the profile for the kept session, or `None` when there is none (or the
    /// server no longer knows it, which is forgotten here).
    pub async fn session(&self, server: &Url) -> Result<Option<Me>, ShellError> {
        let Some(token) = self.token(server)? else {
            return Ok(None);
        };
        match self.http(server)?.me(&token).await {
            Ok(me) => Ok(Some(me)),
            Err(e) => match self.rejected(server, e) {
                ShellError::SignedOut => Ok(None),
                other => Err(other),
            },
        }
    }

    /// `GET /rooms`.
    pub async fn rooms(&self, server: &Url) -> Result<Vec<RoomSummary>, ShellError> {
        let token = self.token(server)?.ok_or(ShellError::SignedOut)?;
        self.http(server)?
            .rooms(&token)
            .await
            .map_err(|e| self.rejected(server, e))
    }

    /// Starts a loopback sign-in for `server` and returns the address to open. One at a time: a
    /// new one cancels the last. `login_hint` names the account for a dev server's sign-in.
    pub async fn sign_in_begin(
        &self,
        server: &Url,
        login_hint: Option<String>,
    ) -> Result<SignInStart, ShellError> {
        self.sign_in_cancel();
        let http = self.http(server)?;
        let keychain = self.keychain.clone();
        let tokens = self.tokens.clone();
        let server = server.clone();
        let poll = Uuid::new_v4().simple().to_string();
        let result = Arc::new(Mutex::new(SignInPoll::Pending));
        let (start_tx, start_rx) = oneshot::channel::<Url>();
        let options = SignInOptions {
            login_hint: login_hint.filter(|h| !h.trim().is_empty()),
            timeout: Some(self.sign_in_timeout),
        };
        let slot = result.clone();
        let task = tokio::spawn(async move {
            // the page opens the address (in the system browser); here we only hand it over
            let signed = auth::sign_in(&server, options, |start| async move {
                start_tx
                    .send(start)
                    .map_err(|_| "sign-in was cancelled".to_string())
            })
            .await;
            let outcome = match signed {
                Ok(token) => finish_sign_in(&server, &http, &keychain, &tokens, token).await,
                Err(e) => Err(sign_in_error(e)),
            };
            *slot.lock().unwrap() = match outcome {
                Ok(user) => SignInPoll::Ok { user },
                Err(error) => SignInPoll::Error { error },
            };
        });
        let start = match start_rx.await {
            Ok(url) => url,
            Err(_) => {
                // the task ended before it had an address: its error is in the slot
                let _ = task.await;
                let poll_state = result.lock().unwrap().clone();
                return Err(match poll_state {
                    SignInPoll::Error { error } => error,
                    _ => ShellError::SignInFailed {
                        message: "sign-in could not start".into(),
                    },
                });
            }
        };
        *self.sign_in.lock().unwrap() = Some(PendingSignIn {
            poll: poll.clone(),
            result,
            task,
        });
        Ok(SignInStart {
            url: start.to_string(),
            poll,
            expires_in: self.sign_in_timeout.as_secs(),
        })
    }

    /// Where the sign-in named `poll` is. An unknown handle (cancelled, or another attempt's)
    /// reads as failed.
    pub fn sign_in_poll(&self, poll: &str) -> SignInPoll {
        let mut pending = self.sign_in.lock().unwrap();
        let Some(p) = pending.as_ref().filter(|p| p.poll == poll) else {
            return SignInPoll::Error {
                error: ShellError::SignInFailed {
                    message: "no such sign-in (cancelled, or another attempt started)".into(),
                },
            };
        };
        let state = p.result.lock().unwrap().clone();
        if !matches!(state, SignInPoll::Pending) {
            *pending = None;
        }
        state
    }

    /// Stops a sign-in in progress; its loopback listener closes.
    pub fn sign_in_cancel(&self) {
        if let Some(p) = self.sign_in.lock().unwrap().take() {
            p.task.abort();
        }
    }

    /// Sign-out: rooms close, the server is told (`POST /auth/logout`), and the device forgets
    /// the session whether or not the server could be reached.
    pub async fn sign_out(&self, server: &Url) -> Result<SignedOut, ShellError> {
        self.sign_in_cancel();
        self.close_all_rooms();
        self.close_chat_socket();
        let token = self.token(server).unwrap_or(None);
        let server_confirmed = match token {
            Some(token) => self.http(server)?.logout(&token).await.is_ok(),
            None => false,
        };
        self.forget(server)?;
        Ok(SignedOut { server_confirmed })
    }

    /// Opens `room` as a read-only board and hands each event to `sink` as one binary frame
    /// ([`frame`]). The sink returns false once nobody listens, which ends the forwarding.
    /// `display_name` is what peers see. A 401 on the room's socket forgets the session, as it
    /// does on any request. Returns the stream's id, which [`Self::close_room`] takes: a page that
    /// opens the same room again (a reload) and then closes the old stream keeps the new one.
    pub fn open_room(
        &self,
        server: &Url,
        room: &str,
        display_name: Option<String>,
        sink: impl Fn(Vec<u8>) -> bool + Send + 'static,
    ) -> Result<u64, ShellError> {
        if !flowform_protocol::valid_room_id(room) {
            return Err(ShellError::Invalid {
                message: "invalid room id".into(),
            });
        }
        let token = self.token(server)?.ok_or(ShellError::SignedOut)?;
        let display_name = display_name
            .map(|n| n.trim().chars().take(80).collect::<String>())
            .filter(|n| !n.is_empty());
        let (handle, mut events) = room::spawn(RoomConfig {
            http: self.http(server)?,
            room: room.to_owned(),
            token,
            display_name,
        });
        let id = self
            .next_stream
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.rooms.lock().unwrap().insert(id, handle);
        let tokens = self.tokens.clone();
        let keychain = self.keychain.clone();
        let server = server.clone();
        tokio::spawn(async move {
            while let Some(ev) = events.recv().await {
                if matches!(
                    ev,
                    RoomEvent::Status(RoomStatus::Ended(EndReason::Gate(Gate::SessionRejected)))
                ) {
                    tokens.lock().unwrap().remove(&account_for(&server));
                    let _ = keychain.forget(&server);
                }
                if !sink(frame(ev)) {
                    break;
                }
            }
        });
        Ok(id)
    }

    /// A messaging call (`chat::allowed` routes only) with this server's session.
    pub async fn chat_call(&self, server: &Url, call: &ChatCall) -> Result<ChatAnswer, ShellError> {
        let token = self.token(server)?.ok_or(ShellError::SignedOut)?;
        match chat::call(&self.http(server)?, &token, call).await {
            Err(ShellError::SignedOut) => {
                let _ = self.forget(server);
                Err(ShellError::SignedOut)
            }
            other => other,
        }
    }

    /// Opens the `/ws/me` socket for `server` (one at a time: a new one replaces the last) and
    /// hands each frame to `sink` as one JSON string. The sink returns false once nobody
    /// listens, which closes the socket.
    pub fn open_chat_socket(
        &self,
        server: &Url,
        sink: impl Fn(String) -> bool + Send + 'static,
    ) -> Result<(), ShellError> {
        // whatever was open goes first, whichever server it was on: after a server switch (a
        // reload) the last server's socket must not outlive it, even if this open fails
        self.close_chat_socket();
        let token = self.token(server)?.ok_or(ShellError::SignedOut)?;
        let (handle, mut events) = chat::spawn(self.http(server)?, token);
        let mine = handle.clone();
        *self.chat_socket.lock().unwrap() = Some(handle);
        tokio::spawn(async move {
            while let Some(frame) = events.recv().await {
                if !sink(frame) {
                    // nobody listens (the page reloaded or closed): the session ends with it
                    mine.close();
                    break;
                }
            }
        });
        Ok(())
    }

    /// A client frame on the messages socket (typing only).
    pub fn chat_socket_send(&self, frame: &serde_json::Value) -> Result<(), ShellError> {
        match self.chat_socket.lock().unwrap().as_ref() {
            Some(h) => h.send(frame),
            None => Ok(()),
        }
    }

    pub fn close_chat_socket(&self) {
        if let Some(h) = self.chat_socket.lock().unwrap().take() {
            h.close();
        }
    }

    /// A `flowform-media:<key>` source as a presigned URL (`GET /media/url?key=`). The server
    /// checks the key belongs to a room this account is in.
    pub async fn media_url(&self, server: &Url, key: &str) -> Result<PresignedUrl, ShellError> {
        if !media_key_ok(key) {
            return Err(ShellError::Invalid {
                message: "not a media key".into(),
            });
        }
        let token = self.token(server)?.ok_or(ShellError::SignedOut)?;
        self.http(server)?
            .media_url(key, &token)
            .await
            .map_err(|e| self.rejected(server, e))
    }

    /// A file panel's file as a presigned URL (`GET /rooms/:room/assets/:file/url?role=`).
    pub async fn asset_url(
        &self,
        server: &Url,
        room: &str,
        file_id: &str,
        role: &str,
    ) -> Result<PresignedUrl, ShellError> {
        if !flowform_protocol::valid_room_id(room) || !flowform_protocol::valid_room_id(file_id) {
            return Err(ShellError::Invalid {
                message: "invalid room or file id".into(),
            });
        }
        if !ASSET_ROLES.contains(&role) {
            return Err(ShellError::Invalid {
                message: "role is source, display, thumbnail or playback".into(),
            });
        }
        let token = self.token(server)?.ok_or(ShellError::SignedOut)?;
        self.http(server)?
            .asset_url(room, file_id, role, &token)
            .await
            .map_err(|e| self.rejected(server, e))
    }

    /// Whether `server` answers at all (public `GET /maintenance`, a few seconds at most): the
    /// server panel says "can't reach" instead of "Signed in" while it doesn't.
    pub async fn ping(&self, server: &Url) -> Result<Reachability, ShellError> {
        let http = self.http(server)?;
        Ok(
            match tokio::time::timeout(PING_TIMEOUT, http.maintenance_active()).await {
                Ok(Ok(maintenance)) => Reachability {
                    reachable: true,
                    maintenance,
                },
                // it answered, but not as flowform-server's /maintenance does
                Ok(Err(HttpError::Status(_) | HttpError::Gate(_))) => Reachability {
                    reachable: true,
                    maintenance: false,
                },
                Ok(Err(HttpError::Transport(_))) | Err(_) => Reachability {
                    reachable: false,
                    maintenance: false,
                },
            },
        )
    }

    /// Closes one stream ([`Self::open_room`]'s id); an unknown id is a no-op.
    pub fn close_room(&self, stream: u64) {
        if let Some(handle) = self.rooms.lock().unwrap().remove(&stream) {
            handle.close();
        }
    }

    fn close_all_rooms(&self) {
        for (_, handle) in self.rooms.lock().unwrap().drain() {
            handle.close();
        }
    }
}

/// What `GET /rooms/:room/assets/:file/url` serves.
pub const ASSET_ROLES: [&str; 4] = ["source", "display", "thumbnail", "playback"];

const PING_TIMEOUT: Duration = Duration::from_secs(4);

/// `flowform_ping`.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reachability {
    pub reachable: bool,
    pub maintenance: bool,
}

/// An object key as `flowform-media:` names it: path segments of letters, digits, `.`, `_`, `-`;
/// no empty, `.` or `..` segment. The server checks it again (and the room behind it).
pub fn media_key_ok(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 512
        && key.split('/').all(|seg| {
            !seg.is_empty()
                && seg != "."
                && seg != ".."
                && seg
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        })
}

async fn finish_sign_in(
    server: &Url,
    http: &FlowformHttp,
    keychain: &SessionKeychain,
    tokens: &Tokens,
    token: SessionToken,
) -> Result<Me, ShellError> {
    let me = http.me(&token).await?;
    // a keychain that refuses fails the sign-in: a session the app can't keep isn't offered
    keychain.save(server, &token)?;
    tokens.lock().unwrap().insert(account_for(server), token);
    Ok(me)
}

fn sign_in_error(e: SignInError) -> ShellError {
    ShellError::SignInFailed {
        message: match e {
            SignInError::TimedOut => "Sign-in timed out. Try again.".into(),
            other => other.to_string(),
        },
    }
}

// ---------- room frames ----------

/// A room event as JSON (status, welcome, peers): frame tag 0.
pub const FRAME_EVENT: u8 = 0;
/// A whole board (v2) from a new doc (the first sync, or the first after a reconnect): tag 1.
pub const FRAME_SYNCED: u8 = 1;
/// A live Yjs update (v2): frame tag 2.
pub const FRAME_UPDATE: u8 = 2;

/// The JSON part of a tag-0 frame.
#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RoomEventJson {
    Status {
        status: &'static str,
        detail: Option<String>,
        /// why the session ended: `notMigrated`, `notMember`, `unknownRoom`, `notABoard`, `gate`
        reason: Option<&'static str>,
        gate: Option<ShellError>,
        /// the next attempt, while reconnecting
        retry_in_ms: Option<u64>,
    },
    Welcome {
        client_id: String,
        peers: Vec<Peer>,
    },
    Peer {
        change: &'static str,
        peer: Peer,
    },
    PeerLeft {
        client_id: String,
    },
}

/// One binary channel message: a tag byte, then the Yjs bytes (1, 2) or UTF-8 JSON (0). One
/// channel keeps status and updates in order; the bytes reach the webview as an ArrayBuffer,
/// never as a JSON array of numbers. Each tag-1 frame is a whole board from a new doc.
pub fn frame(ev: RoomEvent) -> Vec<u8> {
    let json = match ev {
        RoomEvent::Synced { update } => return tagged(FRAME_SYNCED, update),
        RoomEvent::Update { update } => return tagged(FRAME_UPDATE, update),
        RoomEvent::Status(s) => {
            let (status, detail, reason, gate, retry_in_ms) = match s {
                RoomStatus::Connecting => ("connecting", None, None, None, None),
                RoomStatus::Syncing => ("syncing", None, None, None, None),
                RoomStatus::Live => ("live", None, None, None, None),
                RoomStatus::Reconnecting { delay, error } => (
                    "reconnecting",
                    Some(error),
                    None,
                    None,
                    Some(delay.as_millis() as u64),
                ),
                RoomStatus::Maintenance => (
                    "maintenance",
                    None,
                    None,
                    Some(ShellError::Maintenance),
                    None,
                ),
                RoomStatus::Ended(EndReason::Closed) => ("closed", None, None, None, None),
                RoomStatus::Ended(EndReason::Gate(g)) => (
                    "ended",
                    Some(g.to_string()),
                    Some("gate"),
                    Some(g.into()),
                    None,
                ),
                RoomStatus::Ended(other) => {
                    let reason = match other {
                        EndReason::NotMigrated => "notMigrated",
                        EndReason::NotMember => "notMember",
                        EndReason::UnknownRoom => "unknownRoom",
                        _ => "notABoard",
                    };
                    ("ended", None, Some(reason), None, None)
                }
            };
            RoomEventJson::Status {
                status,
                detail,
                reason,
                gate,
                retry_in_ms,
            }
        }
        RoomEvent::Welcome { client_id, peers } => RoomEventJson::Welcome {
            client_id: client_id.to_string(),
            peers,
        },
        RoomEvent::PeerJoined(peer) => RoomEventJson::Peer {
            change: "joined",
            peer,
        },
        RoomEvent::PeerPresence(peer) => RoomEventJson::Peer {
            change: "presence",
            peer,
        },
        RoomEvent::PeerLeft { client_id } => RoomEventJson::PeerLeft {
            client_id: client_id.to_string(),
        },
    };
    tagged(
        FRAME_EVENT,
        serde_json::to_vec(&json).expect("room events serialize"),
    )
}

fn tagged(tag: u8, body: Vec<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 1);
    out.push(tag);
    out.extend(body);
    out
}

#[cfg(test)]
mod tests {
    use super::super::keychain::MemoryStore;
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// A stand-in flowform-server: answers `/auth/me`, `/rooms` and `/auth/logout` from a
    /// table, records what it was asked, and redirects `/auth/google/start` to the callback
    /// with `token` (the dev sign-in's shape).
    struct FakeServer {
        url: Url,
        logouts: Arc<AtomicUsize>,
        seen: Arc<Mutex<Vec<String>>>,
    }

    async fn fake_server(token: Uuid, me_status: u16, extra_headers: &'static str) -> FakeServer {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let url = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let logouts = Arc::new(AtomicUsize::new(0));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (lo, sn) = (logouts.clone(), seen.clone());
        tokio::spawn(async move {
            loop {
                let (mut s, _) = listener.accept().await.unwrap();
                let (lo, sn) = (lo.clone(), sn.clone());
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let head = String::from_utf8_lossy(&buf[..n]).to_string();
                    let line = head.lines().next().unwrap_or("").to_string();
                    let authed = head
                        .to_ascii_lowercase()
                        .contains(&format!("authorization: bearer {}", token.simple()));
                    let version = head.to_ascii_lowercase().contains(&format!(
                        "x-flowform-client-version: {}",
                        super::super::CLIENT_VERSION
                    ));
                    sn.lock()
                        .unwrap()
                        .push(format!("{line} authed={authed} version={version}"));
                    let target = line.split(' ').nth(1).unwrap_or("").to_string();
                    let (status, body, location) = if target.starts_with("/auth/google/start") {
                        let start = Url::parse(&format!("http://x{target}")).unwrap();
                        let cb = start
                            .query_pairs()
                            .find(|(k, _)| k == "cb")
                            .map(|(_, v)| v.into_owned())
                            .unwrap();
                        (
                            303,
                            String::new(),
                            Some(format!("{cb}?session_token={}", token.simple())),
                        )
                    } else if target == "/auth/me" {
                        if !authed {
                            (401, "{}".into(), None)
                        } else if me_status != 200 {
                            (me_status, "{}".into(), None)
                        } else {
                            (200, r#"{"user_id":"u1","display_name":"Ed Itor","email":"editor@flowform.test","avatar_url":null,"is_admin":false,"role":"user","email_verified":true,"company_member":false}"#.into(), None)
                        }
                    } else if target == "/rooms" {
                        if authed {
                            (200, r#"[{"room_id":"dev-every-kind","name":"Dev: every primitive kind","role":"owner","asset_count":3}]"#.into(), None)
                        } else {
                            (401, "{}".into(), None)
                        }
                    } else if target == "/auth/logout" {
                        lo.fetch_add(1, Ordering::SeqCst);
                        (204, String::new(), None)
                    } else {
                        (404, String::new(), None)
                    };
                    let reason = match status {
                        200 => "OK",
                        204 => "No Content",
                        303 => "See Other",
                        401 => "Unauthorized",
                        426 => "Upgrade Required",
                        503 => "Service Unavailable",
                        _ => "Not Found",
                    };
                    let mut resp = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{extra_headers}",
                        body.len()
                    );
                    if let Some(l) = location {
                        resp.push_str(&format!("Location: {l}\r\n"));
                    }
                    resp.push_str("\r\n");
                    resp.push_str(&body);
                    let _ = s.write_all(resp.as_bytes()).await;
                    let _ = s.shutdown().await;
                });
            }
        });
        FakeServer { url, logouts, seen }
    }

    fn service() -> (Arc<MemoryStore>, FlowformService) {
        super::super::http::install_crypto_provider();
        let store = Arc::new(MemoryStore::default());
        let svc = FlowformService::new(SessionKeychain::new(store.clone()))
            .with_sign_in_timeout(Duration::from_secs(5));
        (store, svc)
    }

    /// Follows the start address like a browser would (one redirect to the loopback callback).
    async fn browse(start: &str) {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let _ = client.get(start).send().await;
    }

    async fn wait_signed_in(svc: &FlowformService, poll: &str) -> SignInPoll {
        for _ in 0..100 {
            let p = svc.sign_in_poll(poll);
            if !matches!(p, SignInPoll::Pending) {
                return p;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        panic!("sign-in never finished");
    }

    #[tokio::test]
    async fn sign_in_restore_rooms_and_sign_out() {
        let token = Uuid::new_v4();
        let fake = fake_server(token, 200, "").await;
        let (store, svc) = service();

        assert_eq!(svc.session(&fake.url).await.unwrap(), None);
        assert_eq!(svc.rooms(&fake.url).await, Err(ShellError::SignedOut));

        let start = svc
            .sign_in_begin(&fake.url, Some("editor@flowform.test".into()))
            .await
            .unwrap();
        assert!(start
            .url
            .contains("/auth/google/start?cb=http%3A%2F%2F127.0.0.1%3A"));
        assert!(start.url.contains("login_hint=editor%40flowform.test"));
        browse(&start.url).await;
        let SignInPoll::Ok { user } = wait_signed_in(&svc, &start.poll).await else {
            panic!("not signed in");
        };
        assert_eq!(user.email, "editor@flowform.test");
        // the token is in the keychain, under the server's origin, and nowhere in what the webview gets
        let kept = store.raw(&account_for(&fake.url)).unwrap();
        assert_eq!(kept, token.simple().to_string());
        assert!(!serde_json::to_string(&user).unwrap().contains(&kept));
        assert!(!serde_json::to_string(&start).unwrap().contains(&kept));

        // a fresh launch restores the session from the keychain
        let relaunch = FlowformService::new(SessionKeychain::new(store.clone()));
        let me = relaunch.session(&fake.url).await.unwrap().unwrap();
        assert_eq!(me.display_name, "Ed Itor");
        let rooms = relaunch.rooms(&fake.url).await.unwrap();
        assert_eq!(rooms[0].room_id, "dev-every-kind");
        assert_eq!(rooms[0].role, "owner");

        // sign-out tells the server and the device forgets
        let out = relaunch.sign_out(&fake.url).await.unwrap();
        assert!(out.server_confirmed);
        assert_eq!(fake.logouts.load(Ordering::SeqCst), 1);
        assert!(store.is_empty());
        assert_eq!(relaunch.session(&fake.url).await.unwrap(), None);
        assert_eq!(relaunch.rooms(&fake.url).await, Err(ShellError::SignedOut));

        // every request the app made said which client it is (the browser's hops, the start page
        // and the result page, are the browser's) and carried the bearer
        let seen = fake.seen.lock().unwrap().clone();
        let app: Vec<_> = seen
            .iter()
            .filter(|l| !l.starts_with("GET /auth/google/") && !l.starts_with("GET /auth/native/"))
            .collect();
        assert_eq!(app.len(), 4, "{seen:?}");
        assert!(
            app.iter()
                .all(|l| l.contains("version=true") && l.contains("authed=true")),
            "{seen:?}"
        );
        assert!(seen
            .iter()
            .any(|l| l.starts_with("POST /auth/logout") && l.contains("authed=true")));
    }

    #[tokio::test]
    async fn sign_out_forgets_the_session_even_when_the_server_is_gone() {
        let (store, svc) = service();
        let gone = Url::parse("http://127.0.0.1:9").unwrap();
        store.put_raw(&account_for(&gone), &Uuid::new_v4().simple().to_string());
        let out = svc.sign_out(&gone).await.unwrap();
        assert!(!out.server_confirmed);
        assert!(store.is_empty());
    }

    #[tokio::test]
    async fn a_rejected_session_is_forgotten() {
        let fake = fake_server(Uuid::new_v4(), 200, "").await;
        let (store, svc) = service();
        // a token the server doesn't know
        store.put_raw(
            &account_for(&fake.url),
            &Uuid::new_v4().simple().to_string(),
        );
        assert_eq!(svc.session(&fake.url).await.unwrap(), None);
        assert!(store.is_empty());
    }

    #[tokio::test]
    async fn gates_reach_the_webview_as_states() {
        let token = Uuid::new_v4();
        for (status, headers, want) in [
            (
                426,
                "X-Flowform-Min-Client-Version: 9.0.0\r\n",
                ShellError::UpdateRequired {
                    min: Some("9.0.0".into()),
                },
            ),
            (
                503,
                "x-flowform-maintenance: 1\r\n",
                ShellError::Maintenance,
            ),
            (503, "", ShellError::Refused { status: 503 }),
        ] {
            let fake = fake_server(token, status, headers).await;
            let (store, svc) = service();
            store.put_raw(&account_for(&fake.url), &token.simple().to_string());
            assert_eq!(svc.session(&fake.url).await, Err(want));
            // a gate is not a sign-out: the session is kept
            assert!(!store.is_empty());
        }
        let json = serde_json::to_value(ShellError::UpdateRequired {
            min: Some("9.0.0".into()),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"kind": "updateRequired", "min": "9.0.0"})
        );
        assert_eq!(
            serde_json::to_value(ShellError::Maintenance).unwrap(),
            serde_json::json!({"kind": "maintenance"})
        );
    }

    #[tokio::test]
    async fn a_cancelled_sign_in_reads_as_failed_and_a_locked_keychain_says_so() {
        let token = Uuid::new_v4();
        let fake = fake_server(token, 200, "").await;
        let (store, svc) = service();
        let start = svc.sign_in_begin(&fake.url, None).await.unwrap();
        svc.sign_in_cancel();
        assert!(matches!(
            svc.sign_in_poll(&start.poll),
            SignInPoll::Error { .. }
        ));

        store.set_failing(true);
        let start = svc.sign_in_begin(&fake.url, None).await.unwrap();
        browse(&start.url).await;
        let SignInPoll::Error { error } = wait_signed_in(&svc, &start.poll).await else {
            panic!("expected the keychain error");
        };
        assert!(matches!(error, ShellError::Keychain { .. }));
    }

    #[test]
    fn frames_are_tagged_bytes() {
        let f = frame(RoomEvent::Update {
            update: vec![9, 8, 7],
        });
        assert_eq!(f, vec![FRAME_UPDATE, 9, 8, 7]);
        let f = frame(RoomEvent::Synced { update: vec![1] });
        assert_eq!(f, vec![FRAME_SYNCED, 1]);
        let f = frame(RoomEvent::Status(RoomStatus::Ended(EndReason::Gate(
            Gate::UpdateRequired { min: None },
        ))));
        assert_eq!(f[0], FRAME_EVENT);
        let v: serde_json::Value = serde_json::from_slice(&f[1..]).unwrap();
        assert_eq!(v["type"], "status");
        assert_eq!(v["status"], "ended");
        assert_eq!(v["reason"], "gate");
        assert_eq!(v["gate"]["kind"], "updateRequired");

        let f = frame(RoomEvent::Status(RoomStatus::Ended(EndReason::NotMigrated)));
        let v: serde_json::Value = serde_json::from_slice(&f[1..]).unwrap();
        assert_eq!(v["reason"], "notMigrated");
        let f = frame(RoomEvent::Status(RoomStatus::Reconnecting {
            delay: Duration::from_secs(2),
            error: "closed".into(),
        }));
        let v: serde_json::Value = serde_json::from_slice(&f[1..]).unwrap();
        assert_eq!(v["status"], "reconnecting");
        assert_eq!(v["retryInMs"], 2000);
    }

    #[test]
    fn media_keys() {
        assert!(media_key_ok("dev-every-kind/7d51f212/seed.bin"));
        assert!(!media_key_ok(""));
        assert!(!media_key_ok("a/../b"));
        assert!(!media_key_ok("/abs"));
        assert!(!media_key_ok("a//b"));
        assert!(!media_key_ok("a/b?c=d"));
        assert!(!media_key_ok("a b"));
    }

    /// A `/ws/me` stand-in: accepts sockets, says when each one opens and when it ends.
    async fn ws_server() -> (Url, tokio::sync::mpsc::UnboundedReceiver<&'static str>) {
        use futures_util::StreamExt;
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let url = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            loop {
                let (s, _) = listener.accept().await.unwrap();
                let tx = tx.clone();
                tokio::spawn(async move {
                    let Ok(mut ws) = tokio_tungstenite::accept_async(s).await else {
                        return;
                    };
                    let _ = tx.send("open");
                    while let Some(Ok(m)) = ws.next().await {
                        if m.is_close() {
                            break;
                        }
                    }
                    let _ = tx.send("ended");
                });
            }
        });
        (url, rx)
    }

    async fn next(rx: &mut tokio::sync::mpsc::UnboundedReceiver<&'static str>) -> &'static str {
        tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
            .await
            .expect("in time")
            .expect("open")
    }

    #[tokio::test]
    async fn a_server_switch_closes_the_last_servers_messages_socket() {
        super::super::http::install_crypto_provider();
        let (a, mut a_events) = ws_server().await;
        let (b, mut b_events) = ws_server().await;
        let (store, svc) = service();
        store.put_raw(&account_for(&a), &Uuid::new_v4().simple().to_string());
        svc.open_chat_socket(&a, |_| true).unwrap();
        assert_eq!(next(&mut a_events).await, "open");
        // switched to b, where this device isn't signed in yet: the open fails, and a's socket goes anyway
        assert_eq!(
            svc.open_chat_socket(&b, |_| true),
            Err(ShellError::SignedOut)
        );
        assert_eq!(next(&mut a_events).await, "ended");
        // signed in on b: b's socket opens, and only b's
        store.put_raw(&account_for(&b), &Uuid::new_v4().simple().to_string());
        svc.open_chat_socket(&b, |_| true).unwrap();
        assert_eq!(next(&mut b_events).await, "open");
        assert!(a_events.try_recv().is_err(), "nothing reopened on a");
    }

    #[tokio::test]
    async fn a_socket_nobody_listens_to_closes() {
        super::super::http::install_crypto_provider();
        let (a, mut a_events) = ws_server().await;
        let (store, svc) = service();
        store.put_raw(&account_for(&a), &Uuid::new_v4().simple().to_string());
        // the page reloaded: its channel refuses the first frame
        svc.open_chat_socket(&a, |_| false).unwrap();
        assert_eq!(next(&mut a_events).await, "open");
        assert_eq!(next(&mut a_events).await, "ended");
    }
}
