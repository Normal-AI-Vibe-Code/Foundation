//! One room socket on flowform-server, ported from flowform-desktop
//! `src/main/room/{room-session,socket,lease}.ts`.
//!
//! Per connection: fetch the layout epoch → declare a lease in the upgrade
//! headers → `GET /ws/:room` with the bearer and client version → send
//! `Hello` (the server wants a first frame within 10 s) and
//! `DocSyncRequest{state_vector}` → `Welcome` → `DocSyncResponse` (applied to
//! the local [`Doc`]) → live `DocUpdate`s and peer events.
//!
//! Liveness: a WebSocket ping every 20 s; no inbound traffic for 60 s drops
//! the connection. A lost connection reconnects with [`ReconnectBackoff`];
//! the local document is never discarded, the reconnect's state-vector sync
//! fetches exactly what is missing, and a writer replays its whole state so
//! offline edits reach the server. Maintenance (503 or close 4503) parks and
//! polls `GET /maintenance`; 426 / close 1008, 401 and 403/404 end the session.
//!
//! Every Yjs payload on this wire is update encoding **v2**.

use std::time::{Duration, Instant};

use flowform_protocol::maintenance::MAINTENANCE_CLOSE_CODE;
use flowform_protocol::{decode, encode, ClientId, ClientMsg, ServerMsg, CLIENT_VERSION_HEADER};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Doc, ReadTxn, StateVector, Transact, TransactionMut, Update};

use super::backoff::ReconnectBackoff;
use super::http::{classify, http_headers, FlowformHttp, Gate, HttpError};
use super::{SessionToken, CLIENT_VERSION};

pub const PING_INTERVAL: Duration = Duration::from_secs(20);
pub const ACTIVITY_TIMEOUT: Duration = Duration::from_secs(60);
const MAINTENANCE_POLL: Duration = Duration::from_secs(30);

pub const BOARD_CAPABILITY_HEADER: &str = "x-flowform-board-capability";
pub const ROOM_EPOCH_HEADER: &str = "x-flowform-room-epoch";
pub const PLANE_CAPABILITY: &str = "plane-v1";
pub const FRAME_CAPABILITY_HEADER: &str = "x-flowform-frame-capability";
pub const FRAME_LATTICE_CAPABILITY: &str = "frame-lattice-v1";

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    ReadOnly,
    ReadWrite,
}

#[derive(Clone)]
pub struct RoomConfig {
    pub http: FlowformHttp,
    pub room: String,
    pub token: SessionToken,
    pub access: Access,
}

/// The layout lease one connection declares (`room/epoch.rs` on the server).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lease {
    /// Epoch 0: an unmigrated room; no capability headers.
    Legacy,
    /// The socket declares `plane-v1`, the epoch and `frame-lattice-v1`.
    Plane { epoch: i64, read_only: bool },
}

impl Lease {
    pub fn headers(self) -> Vec<(&'static str, String)> {
        match self {
            Lease::Legacy => vec![],
            Lease::Plane { epoch, .. } => vec![
                (BOARD_CAPABILITY_HEADER, PLANE_CAPABILITY.into()),
                (ROOM_EPOCH_HEADER, epoch.to_string()),
                (FRAME_CAPABILITY_HEADER, FRAME_LATTICE_CAPABILITY.into()),
            ],
        }
    }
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EndReason {
    Gate(Gate),
    Closed,
}

#[derive(Debug, Clone)]
pub enum RoomEvent {
    Status(RoomStatus),
    Welcome {
        client_id: ClientId,
        peers: usize,
        lease: Lease,
    },
    /// The `DocSyncResponse` payload (v2), already applied to the local doc.
    Synced {
        update: Vec<u8>,
    },
    /// A live `DocUpdate` payload (v2), already applied to the local doc.
    Update {
        update: Vec<u8>,
    },
    PeerJoined {
        client_id: ClientId,
    },
    PeerPresence {
        client_id: ClientId,
    },
    PeerLeft {
        client_id: ClientId,
    },
}

enum Command {
    /// A local edit (v2), sent when the connection is a synced writer.
    Local(Vec<u8>),
    /// Sends a `DocUpdate` as-is, whatever the access (for checks only).
    Raw(Vec<u8>),
    Close,
}

/// The app's side of a running room session.
pub struct RoomHandle {
    doc: Doc,
    cmd: mpsc::UnboundedSender<Command>,
}

impl RoomHandle {
    /// The replica. Remote updates are applied to it before their event is sent.
    pub fn doc(&self) -> &Doc {
        &self.doc
    }

    /// Edits the replica and sends the edit to the server (when writable).
    pub fn edit<R>(&self, f: impl FnOnce(&mut TransactionMut) -> R) -> R {
        let (out, update) = {
            let mut txn = self.doc.transact_mut();
            let out = f(&mut txn);
            (out, txn.encode_update_v2())
        };
        let _ = self.cmd.send(Command::Local(update));
        out
    }

    /// Sends a `DocUpdate` without applying it or checking access. Used to
    /// confirm the server drops a viewer's writes.
    pub fn send_raw_update(&self, update_v2: Vec<u8>) {
        let _ = self.cmd.send(Command::Raw(update_v2));
    }

    /// Sends `Bye`, closes the socket and ends the session.
    pub fn close(&self) {
        let _ = self.cmd.send(Command::Close);
    }
}

/// Starts a session on the current tokio runtime.
pub fn spawn(cfg: RoomConfig) -> (RoomHandle, mpsc::UnboundedReceiver<RoomEvent>) {
    let doc = Doc::new();
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (ev_tx, ev_rx) = mpsc::unbounded_channel();
    let session = Session {
        cfg,
        doc: doc.clone(),
        cmd: cmd_rx,
        events: ev_tx,
        backoff: ReconnectBackoff::default(),
        dirty: false,
    };
    tokio::spawn(session.run());
    (RoomHandle { doc, cmd: cmd_tx }, ev_rx)
}

struct Session {
    cfg: RoomConfig,
    doc: Doc,
    cmd: mpsc::UnboundedReceiver<Command>,
    events: mpsc::UnboundedSender<RoomEvent>,
    backoff: ReconnectBackoff,
    /// Local edits made while no writer connection was synced.
    dirty: bool,
}

/// Why a connect attempt or a connection ended.
#[derive(Debug)]
pub(crate) enum Stop {
    Retry(String),
    Maintenance,
    Gate(Gate),
    Closed,
}

impl From<HttpError> for Stop {
    fn from(e: HttpError) -> Self {
        match e {
            HttpError::Gate(Gate::Maintenance) => Stop::Maintenance,
            HttpError::Gate(g) => Stop::Gate(g),
            other => Stop::Retry(other.to_string()),
        }
    }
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
                Ok((socket, lease)) => {
                    self.backoff.connection_installed(Instant::now());
                    let stop = self.drive(socket, lease, reconnect).await;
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
                Stop::Gate(g) => return self.status(RoomStatus::Ended(EndReason::Gate(g))),
                Stop::Closed => return self.status(RoomStatus::Ended(EndReason::Closed)),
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
                    Some(Command::Local(_)) => self.dirty = true,
                    Some(Command::Raw(_)) => {}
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

    async fn connect(&self) -> Result<(Socket, Lease), Stop> {
        let cfg = &self.cfg;
        let lease = match cfg.http.layout_epoch(&cfg.room, &cfg.token).await {
            Ok(e) if e.epoch == 0 && e.writes_held => {
                return Err(Stop::Retry("the room layout migration holds writes".into()))
            }
            Ok(e) if e.epoch == 0 => Lease::Legacy,
            Ok(e) => Lease::Plane {
                epoch: e.epoch,
                read_only: cfg.access == Access::ReadOnly || e.writes_held,
            },
            // Like the desktop: a failed epoch fetch connects legacy (a plane
            // room then refuses our writes), unless it is a gate.
            Err(HttpError::Gate(g)) => return Err(HttpError::Gate(g).into()),
            Err(_) => Lease::Legacy,
        };

        let url = cfg.http.room_socket_url(&cfg.room);
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(|e| Stop::Retry(e.to_string()))?;
        let headers = request.headers_mut();
        let bearer = HeaderValue::from_str(&cfg.token.bearer()).expect("ascii bearer");
        headers.insert("authorization", bearer);
        headers.insert(
            CLIENT_VERSION_HEADER,
            HeaderValue::from_static(CLIENT_VERSION),
        );
        for (name, value) in lease.headers() {
            headers.insert(name, HeaderValue::from_str(&value).expect("ascii header"));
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
            Ok((socket, _response)) => Ok((socket, lease)),
            Err(tungstenite::Error::Http(response)) => {
                let status = response.status().as_u16();
                let headers =
                    http_headers::Map::new(response.headers().iter().map(|(k, v)| {
                        (k.as_str().to_owned(), v.to_str().unwrap_or("").to_owned())
                    }));
                Err(match classify(status, &headers) {
                    Some(Gate::Maintenance) => Stop::Maintenance,
                    Some(g) => Stop::Gate(g),
                    None => Stop::Retry(format!("upgrade refused: HTTP {status}")),
                })
            }
            Err(e) => Err(Stop::Retry(e.to_string())),
        }
    }

    async fn drive(&mut self, mut ws: Socket, lease: Lease, reconnect: bool) -> Stop {
        let writable = self.cfg.access == Access::ReadWrite
            && !matches!(
                lease,
                Lease::Plane {
                    read_only: true,
                    ..
                }
            );
        let state_vector = self.doc.transact().state_vector().encode_v2();
        for msg in [
            ClientMsg::Hello { display_name: None },
            ClientMsg::DocSyncRequest { state_vector },
        ] {
            if let Err(e) = send(&mut ws, &msg).await {
                return Stop::Retry(e);
            }
        }
        self.status(RoomStatus::Syncing);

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
                        ServerMsg::Welcome { client_id, peers, .. } => {
                            self.emit(RoomEvent::Welcome { client_id, peers: peers.len(), lease });
                        }
                        ServerMsg::DocSyncResponse { update } => {
                            if let Err(e) = apply_v2(&self.doc, &update) {
                                return Stop::Retry(format!("initial sync failed: {e}"));
                            }
                            synced = true;
                            self.status(RoomStatus::Live);
                            self.emit(RoomEvent::Synced { update });
                            // Offline edits reach the server only through this
                            // replay: the server never asks for our diff.
                            if writable && (reconnect || self.dirty) {
                                let full = self.doc.transact().encode_state_as_update_v2(&StateVector::default());
                                if let Err(e) = send(&mut ws, &ClientMsg::DocUpdate { update: full }).await {
                                    return Stop::Retry(e);
                                }
                                self.dirty = false;
                            }
                        }
                        ServerMsg::DocUpdate { update } => {
                            if let Err(e) = apply_v2(&self.doc, &update) {
                                return Stop::Retry(format!("remote update failed: {e}"));
                            }
                            self.emit(RoomEvent::Update { update });
                        }
                        ServerMsg::PeerJoined { client_id, .. } => self.emit(RoomEvent::PeerJoined { client_id }),
                        ServerMsg::PeerPresence { client_id, .. } => self.emit(RoomEvent::PeerPresence { client_id }),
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
                cmd = self.cmd.recv() => {
                    let update = match cmd {
                        Some(Command::Local(update)) if synced && writable => update,
                        Some(Command::Local(_)) => { self.dirty = true; continue }
                        Some(Command::Raw(update)) => update,
                        Some(Command::Close) | None => {
                            let _ = send(&mut ws, &ClientMsg::Bye).await;
                            let _ = ws.close(None).await;
                            return Stop::Closed;
                        }
                    };
                    if let Err(e) = send(&mut ws, &ClientMsg::DocUpdate { update }).await {
                        return Stop::Retry(e);
                    }
                }
            }
        }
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

pub(crate) fn closed(close: Option<tungstenite::protocol::CloseFrame>) -> Stop {
    let Some(frame) = close else {
        return Stop::Retry("closed".into());
    };
    match frame.code {
        CloseCode::Library(c) if c == MAINTENANCE_CLOSE_CODE => Stop::Maintenance,
        // the server's minimum-client-version gate (`client_version::close_frame`)
        CloseCode::Policy => Stop::Gate(Gate::UpdateRequired { min: None }),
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
mod tests {
    use super::*;
    use yrs::{Map, WriteTxn};

    #[test]
    fn lease_headers() {
        assert!(Lease::Legacy.headers().is_empty());
        let h = Lease::Plane {
            epoch: 3,
            read_only: false,
        }
        .headers();
        assert_eq!(
            h,
            vec![
                (BOARD_CAPABILITY_HEADER, "plane-v1".to_string()),
                (ROOM_EPOCH_HEADER, "3".to_string()),
                (FRAME_CAPABILITY_HEADER, "frame-lattice-v1".to_string()),
            ]
        );
    }

    #[test]
    fn close_codes() {
        use tungstenite::protocol::CloseFrame;
        let frame = |code: u16| {
            Some(CloseFrame {
                code: code.into(),
                reason: "x".into(),
            })
        };
        assert!(matches!(closed(frame(4503)), Stop::Maintenance));
        assert!(matches!(
            closed(frame(1008)),
            Stop::Gate(Gate::UpdateRequired { .. })
        ));
        assert!(matches!(closed(frame(1012)), Stop::Retry(_)));
        assert!(matches!(closed(None), Stop::Retry(_)));
    }

    #[test]
    fn v2_round_trip_and_bad_bytes() {
        let a = Doc::new();
        {
            let mut txn = a.transact_mut();
            txn.get_or_insert_map("m").insert(&mut txn, "k", 1);
        }
        let update = a
            .transact()
            .encode_state_as_update_v2(&StateVector::default());
        let b = Doc::new();
        apply_v2(&b, &update).unwrap();
        assert_eq!(b.transact().state_vector(), a.transact().state_vector());
        assert!(apply_v2(&b, &[0xff, 0x00, 0x13]).is_err());
    }

    #[test]
    fn wss_has_a_tls_connector() {
        assert!(matches!(
            tls_connector(),
            Ok(tokio_tungstenite::Connector::Rustls(_))
        ));
    }

    /// The client id width the server relies on (`small-client`).
    #[test]
    fn client_ids_are_32_bit() {
        for _ in 0..64 {
            assert!(Doc::new().client_id().get() <= u64::from(u32::MAX));
        }
    }
}
