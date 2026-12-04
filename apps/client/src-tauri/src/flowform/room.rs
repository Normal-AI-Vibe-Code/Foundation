//! One room on flowform-server, read as a **Foundation board** (schema 7, "v6"): the M2
//! read-only bridge (monorepo #473; the server side is flowform-server `room::board_v6`).
//!
//! Per connection:
//!
//! 1. `GET /ws/:room` with the bearer, `x-flowform-client-version` and
//!    `x-flowform-board-capability: foundation-v6`. Nothing else: no `plane-v1`, no room epoch
//!    (those are a Flowform writer's layout lease, and this client never writes).
//! 2. The `101` must echo `x-flowform-board-capability: foundation-v6`. Without the echo the
//!    server would be serving the Flowform document, which is not a board: the session ends
//!    ([`EndReason::NotABoard`]) instead of drawing it.
//! 3. `Hello { display_name: None }` at once (the server wants a first frame within 10 s) →
//!    `Welcome` → `DocSyncRequest` with the state vector of a **new, empty** doc →
//!    `DocSyncResponse` → live `DocUpdate`s and peer events.
//!
//! **Every connection starts from an empty doc.** A board migrated again has a different Yjs
//! history, so the replica of an earlier connection is thrown away, never merged: each
//! [`RoomEvent::Synced`] is a whole board, and the webview replaces its doc with it.
//!
//! **No write path.** There is no command that sends a `DocUpdate`; the server drops one from a
//! v6 socket anyway. Presence (`PresenceUpdate`) is the only thing this client sends after the
//! sync request, and it says who is here, never what the board holds.
//!
//! Refusals at upgrade: `409` the room has no board yet ([`EndReason::NotMigrated`]), `403` not
//! a member, `404` no such room, `401` the session is over, `426` this client is too old, `503`
//! with `x-flowform-maintenance: 1` maintenance (parks and polls `GET /maintenance`). Anything
//! else, and a dropped connection, reconnects with [`ReconnectBackoff`].
//!
//! Liveness: a WebSocket ping every 20 s; no inbound traffic for 60 s drops the connection.
//! Every Yjs payload on this wire is update encoding **v2**.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use flowform_protocol::maintenance::MAINTENANCE_CLOSE_CODE;
use flowform_protocol::{
    decode, encode, ClientId, ClientMsg, Presence, ServerMsg, CLIENT_VERSION_HEADER,
};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Doc, ReadTxn, StateVector, Transact, Update};

use super::backoff::ReconnectBackoff;
use super::http::{http_headers, FlowformHttp, Gate};
use super::{SessionToken, CLIENT_VERSION};

pub const PING_INTERVAL: Duration = Duration::from_secs(20);
pub const ACTIVITY_TIMEOUT: Duration = Duration::from_secs(60);
const MAINTENANCE_POLL: Duration = Duration::from_secs(30);

/// The upgrade header naming the board format a socket reads (echoed on the `101`).
pub const BOARD_CAPABILITY_HEADER: &str = "x-flowform-board-capability";
/// The Foundation board format, schema 7.
pub const FOUNDATION_V6: &str = "foundation-v6";

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Clone)]
pub struct RoomConfig {
    pub http: FlowformHttp,
    pub room: String,
    pub token: SessionToken,
    /// The name peers see (sent in `PresenceUpdate`); the server stamps the user id.
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RoomStatus {
    Connecting,
    Syncing,
    Live,
    Reconnecting { delay: Duration, error: String },
    Maintenance,
    Ended(EndReason),
}

/// Why a room session ended for good (reconnecting would get the same answer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EndReason {
    /// 401 (session over), 426 (client too old) or close 1008.
    Gate(Gate),
    /// 409: the room has no Foundation board yet (not migrated on this server).
    NotMigrated,
    /// 403: this account is not a member of the room.
    NotMember,
    /// 404: no such room.
    UnknownRoom,
    /// The `101` did not echo `foundation-v6`: the server would serve a Flowform document.
    NotABoard,
    /// The app closed the room.
    Closed,
}

/// Someone else in the room, as their presence says. Never board content.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub client_id: String,
    pub display_name: Option<String>,
    /// Stamped by the server from the peer's session.
    pub user_id: Option<String>,
    /// The Flowform board the peer is looking at (Electron peers).
    pub viewed_board_id: Option<String>,
    /// In the peer's own coordinates (a Flowform canvas for Electron peers).
    pub cursor: Option<[f64; 2]>,
    pub selected: usize,
}

impl Peer {
    fn new(client_id: ClientId, p: &Presence) -> Self {
        Self {
            client_id: client_id.to_string(),
            display_name: p.display_name.clone(),
            user_id: p.user_id.clone(),
            viewed_board_id: p.viewed_board_id.clone(),
            cursor: p.cursor.map(|c| [c.x, c.y]),
            selected: p.selection.len(),
        }
    }
}

#[derive(Debug, Clone)]
pub enum RoomEvent {
    Status(RoomStatus),
    Welcome {
        client_id: ClientId,
        peers: Vec<Peer>,
    },
    /// A whole board (v2) from a **new** doc: the replica of any earlier connection is gone.
    Synced {
        update: Vec<u8>,
    },
    /// A live `DocUpdate` payload (v2), already applied to the replica.
    Update {
        update: Vec<u8>,
    },
    PeerJoined(Peer),
    PeerPresence(Peer),
    PeerLeft {
        client_id: ClientId,
    },
}

enum Command {
    Presence(Presence),
    Close,
}

/// The app's side of a running room session.
pub struct RoomHandle {
    doc: Arc<Mutex<Doc>>,
    cmd: mpsc::UnboundedSender<Command>,
}

impl RoomHandle {
    /// The replica of the current connection (a new doc after every reconnect).
    pub fn doc(&self) -> Doc {
        self.doc.lock().unwrap().clone()
    }

    /// What peers see of this client. Kept, and sent again after a reconnect.
    pub fn set_presence(&self, presence: Presence) {
        let _ = self.cmd.send(Command::Presence(presence));
    }

    /// Sends `Bye`, closes the socket and ends the session.
    pub fn close(&self) {
        let _ = self.cmd.send(Command::Close);
    }
}

/// Starts a session on the current tokio runtime.
pub fn spawn(cfg: RoomConfig) -> (RoomHandle, mpsc::UnboundedReceiver<RoomEvent>) {
    spawn_with(cfg, ReconnectBackoff::default())
}

/// [`spawn`] with its own reconnect pacing (tests use a fast one).
pub fn spawn_with(
    cfg: RoomConfig,
    backoff: ReconnectBackoff,
) -> (RoomHandle, mpsc::UnboundedReceiver<RoomEvent>) {
    let doc = Arc::new(Mutex::new(Doc::new()));
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (ev_tx, ev_rx) = mpsc::unbounded_channel();
    let presence = Presence {
        cursor: None,
        selection: Vec::new(),
        display_name: cfg.display_name.clone(),
        viewed_board_id: None,
        user_id: None,
    };
    let session = Session {
        cfg,
        doc: doc.clone(),
        cmd: cmd_rx,
        events: ev_tx,
        backoff,
        presence,
    };
    tokio::spawn(session.run());
    (RoomHandle { doc, cmd: cmd_tx }, ev_rx)
}

struct Session {
    cfg: RoomConfig,
    doc: Arc<Mutex<Doc>>,
    cmd: mpsc::UnboundedReceiver<Command>,
    events: mpsc::UnboundedSender<RoomEvent>,
    backoff: ReconnectBackoff,
    presence: Presence,
}

/// Why a connect attempt or a connection ended.
#[derive(Debug, PartialEq)]
enum Stop {
    Retry(String),
    Maintenance,
    End(EndReason),
}

impl Session {
    fn emit(&self, ev: RoomEvent) {
        let _ = self.events.send(ev);
    }

    fn status(&self, s: RoomStatus) {
        self.emit(RoomEvent::Status(s));
    }

    async fn run(mut self) {
        let mut reconnect = false;
        let mut last_error = String::new();
        loop {
            if reconnect {
                let delay = self.backoff.next_attempt();
                self.status(RoomStatus::Reconnecting {
                    delay,
                    error: last_error.clone(),
                });
                if self.idle(delay).await.is_err() {
                    return self.status(RoomStatus::Ended(EndReason::Closed));
                }
            }
            self.status(RoomStatus::Connecting);
            let stop = match self.connect().await {
                Ok(socket) => {
                    self.backoff.connection_installed(Instant::now());
                    let stop = self.drive(socket).await;
                    self.backoff.connection_lost(Instant::now());
                    stop
                }
                Err(stop) => stop,
            };
            match stop {
                Stop::Retry(e) => {
                    last_error = e;
                    reconnect = true;
                }
                Stop::Maintenance => {
                    self.status(RoomStatus::Maintenance);
                    if self.park().await.is_err() {
                        return self.status(RoomStatus::Ended(EndReason::Closed));
                    }
                    self.backoff.reset();
                    reconnect = true;
                }
                Stop::End(reason) => return self.status(RoomStatus::Ended(reason)),
            }
        }
    }

    /// Waits `delay` while disconnected; `Err` when the app closed the room.
    async fn idle(&mut self, delay: Duration) -> Result<(), ()> {
        let sleep = tokio::time::sleep(delay);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                () = &mut sleep => return Ok(()),
                cmd = self.cmd.recv() => match cmd {
                    Some(Command::Presence(p)) => self.presence = p,
                    Some(Command::Close) | None => return Err(()),
                },
            }
        }
    }

    /// Polls `GET /maintenance` every 30 s ± 20 % until it is off.
    async fn park(&mut self) -> Result<(), ()> {
        loop {
            let jitter = 0.8 + 0.4 * (uuid::Uuid::new_v4().as_bytes()[0] as f64 / 255.0);
            self.idle(MAINTENANCE_POLL.mul_f64(jitter)).await?;
            if let Ok(false) = self.cfg.http.maintenance_active().await {
                return Ok(());
            }
        }
    }

    async fn connect(&self) -> Result<Socket, Stop> {
        let cfg = &self.cfg;
        let url = cfg.http.room_socket_url(&cfg.room);
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(|e| Stop::Retry(e.to_string()))?;
        for (name, value) in upgrade_headers(&cfg.token) {
            request
                .headers_mut()
                .insert(name, HeaderValue::from_str(&value).expect("ascii header"));
        }
        let connector = tls_connector().map_err(Stop::Retry)?;
        match tokio_tungstenite::connect_async_tls_with_config(
            request,
            None,
            false,
            Some(connector),
        )
        .await
        {
            Ok((socket, response)) => {
                let echoed = response
                    .headers()
                    .get_all(BOARD_CAPABILITY_HEADER)
                    .iter()
                    .filter_map(|v| v.to_str().ok())
                    .any(declares_v6);
                if echoed {
                    Ok(socket)
                } else {
                    let mut socket = socket;
                    let _ = socket.close(None).await;
                    Err(Stop::End(EndReason::NotABoard))
                }
            }
            Err(tungstenite::Error::Http(response)) => {
                let headers =
                    http_headers::Map::new(response.headers().iter().map(|(k, v)| {
                        (k.as_str().to_owned(), v.to_str().unwrap_or("").to_owned())
                    }));
                Err(refused(response.status().as_u16(), &headers))
            }
            Err(e) => Err(Stop::Retry(e.to_string())),
        }
    }

    async fn drive(&mut self, mut ws: Socket) -> Stop {
        // A new replica for this connection: the server's board may have a new history.
        let doc = Doc::new();
        if let Err(e) = send(&mut ws, &ClientMsg::Hello { display_name: None }).await {
            return Stop::Retry(e);
        }
        self.status(RoomStatus::Syncing);

        let mut welcomed = false;
        let mut synced = false;
        let mut last_inbound = Instant::now();
        let mut ping =
            tokio::time::interval_at(tokio::time::Instant::now() + PING_INTERVAL, PING_INTERVAL);
        loop {
            tokio::select! {
                frame = ws.next() => {
                    let frame = match frame {
                        None => return Stop::Retry("socket ended".into()),
                        Some(Err(e)) => return Stop::Retry(e.to_string()),
                        Some(Ok(f)) => f,
                    };
                    last_inbound = Instant::now();
                    let bytes = match frame {
                        Message::Binary(b) => b,
                        Message::Close(close) => return closed(close),
                        _ => continue,
                    };
                    let msg = match decode::<ServerMsg>(&bytes) {
                        Ok(m) => m,
                        // unknown variants (ServerMsg is non_exhaustive) and junk are dropped
                        Err(_) => continue,
                    };
                    match msg {
                        ServerMsg::Welcome { client_id, peers, .. } if !welcomed => {
                            welcomed = true;
                            let peers = peers.iter().map(|(id, p)| Peer::new(*id, p)).collect();
                            self.emit(RoomEvent::Welcome { client_id, peers });
                            let state_vector = doc.transact().state_vector().encode_v2();
                            let presence = ClientMsg::PresenceUpdate(self.presence.clone());
                            for msg in [ClientMsg::DocSyncRequest { state_vector }, presence] {
                                if let Err(e) = send(&mut ws, &msg).await {
                                    return Stop::Retry(e);
                                }
                            }
                        }
                        ServerMsg::DocSyncResponse { update } if !synced => {
                            if let Err(e) = apply_v2(&doc, &update) {
                                return Stop::Retry(format!("initial sync failed: {e}"));
                            }
                            synced = true;
                            // the whole replica: the response plus anything that arrived before it
                            let whole = doc.transact().encode_state_as_update_v2(&StateVector::default());
                            *self.doc.lock().unwrap() = doc.clone();
                            self.status(RoomStatus::Live);
                            self.emit(RoomEvent::Synced { update: whole });
                        }
                        ServerMsg::DocUpdate { update } => {
                            if let Err(e) = apply_v2(&doc, &update) {
                                return Stop::Retry(format!("remote update failed: {e}"));
                            }
                            // before the sync, the update is part of the whole board Synced carries
                            if synced {
                                self.emit(RoomEvent::Update { update });
                            }
                        }
                        ServerMsg::PeerJoined { client_id, presence } => self.emit(RoomEvent::PeerJoined(Peer::new(client_id, &presence))),
                        ServerMsg::PeerPresence { client_id, presence } => self.emit(RoomEvent::PeerPresence(Peer::new(client_id, &presence))),
                        ServerMsg::PeerLeft { client_id } => self.emit(RoomEvent::PeerLeft { client_id }),
                        _ => {}
                    }
                }
                _ = ping.tick() => {
                    if last_inbound.elapsed() >= ACTIVITY_TIMEOUT {
                        return Stop::Retry("no traffic for 60 s".into());
                    }
                    if let Err(e) = ws.send(Message::Ping(Vec::new().into())).await {
                        return Stop::Retry(e.to_string());
                    }
                }
                cmd = self.cmd.recv() => match cmd {
                    Some(Command::Presence(p)) => {
                        self.presence = p;
                        if welcomed {
                            if let Err(e) = send(&mut ws, &ClientMsg::PresenceUpdate(self.presence.clone())).await {
                                return Stop::Retry(e);
                            }
                        }
                    }
                    Some(Command::Close) | None => {
                        let _ = send(&mut ws, &ClientMsg::Bye).await;
                        let _ = ws.close(None).await;
                        return Stop::End(EndReason::Closed);
                    }
                },
            }
        }
    }
}

/// The upgrade's headers: the bearer, the client version and the board capability. No layout
/// lease (`plane-v1`, room epoch): those belong to a Flowform writer.
pub fn upgrade_headers(token: &SessionToken) -> Vec<(&'static str, String)> {
    vec![
        ("authorization", token.bearer()),
        (CLIENT_VERSION_HEADER, CLIENT_VERSION.to_owned()),
        (BOARD_CAPABILITY_HEADER, FOUNDATION_V6.to_owned()),
    ]
}

fn declares_v6(value: &str) -> bool {
    value
        .split(',')
        .any(|t| t.trim().eq_ignore_ascii_case(FOUNDATION_V6))
}

/// A refused upgrade: what it means for this session.
fn refused(status: u16, headers: &http_headers::Map) -> Stop {
    match status {
        409 => Stop::End(EndReason::NotMigrated),
        403 => Stop::End(EndReason::NotMember),
        404 => Stop::End(EndReason::UnknownRoom),
        _ => match super::http::classify(status, headers) {
            Some(Gate::Maintenance) => Stop::Maintenance,
            Some(g @ (Gate::UpdateRequired { .. } | Gate::SessionRejected)) => {
                Stop::End(EndReason::Gate(g))
            }
            // 503 without the maintenance header, 5xx, …: try again
            _ => Stop::Retry(format!("upgrade refused: HTTP {status}")),
        },
    }
}

/// `wss://` through rustls (ring, installed once like reqwest's) with the OS's certificate
/// verifier, the same trust as the app's HTTP requests. `ws://` (a local dev server) is plain.
pub(crate) fn tls_connector() -> Result<tokio_tungstenite::Connector, String> {
    use rustls_platform_verifier::ConfigVerifierExt;
    super::http::install_crypto_provider();
    let config = rustls::ClientConfig::with_platform_verifier().map_err(|e| e.to_string())?;
    Ok(tokio_tungstenite::Connector::Rustls(std::sync::Arc::new(
        config,
    )))
}

fn closed(close: Option<tungstenite::protocol::CloseFrame>) -> Stop {
    let Some(frame) = close else {
        return Stop::Retry("closed".into());
    };
    match frame.code {
        CloseCode::Library(c) if c == MAINTENANCE_CLOSE_CODE => Stop::Maintenance,
        // the server's minimum-client-version gate (`client_version::close_frame`)
        CloseCode::Policy => Stop::End(EndReason::Gate(Gate::UpdateRequired { min: None })),
        other => Stop::Retry(format!("closed {other}: {}", frame.reason)),
    }
}

async fn send(ws: &mut Socket, msg: &ClientMsg) -> Result<(), String> {
    let bytes = encode(msg).map_err(|e| e.to_string())?;
    ws.send(Message::Binary(bytes.into()))
        .await
        .map_err(|e| e.to_string())
}

/// Applies a v2 update. yrs can panic on malformed input; that is caught.
pub fn apply_v2(doc: &Doc, update: &[u8]) -> Result<(), String> {
    let update = std::panic::catch_unwind(|| Update::decode_v2(update))
        .map_err(|_| "decoder panicked".to_string())?
        .map_err(|e| e.to_string())?;
    doc.transact_mut()
        .apply_update(update)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "room_tests.rs"]
mod tests;
