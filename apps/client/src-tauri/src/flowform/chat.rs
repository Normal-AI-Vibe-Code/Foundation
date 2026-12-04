//! Messages (ChatForm) on flowform-server: the `/me/*` messaging routes and the `/ws/me` socket,
//! for the webview's ChatForm adapter (`apps/client/src/backend/chat/`).
//!
//! - [`allowed`]: the only routes the webview may reach through [`ChatCall`]. The webview
//!   names a method and a path; anything outside messaging (`/auth/*`, `/admin/*`, rooms, files
//!   beyond a message's own, …) is refused here, before any request leaves. The bearer is added
//!   here and never reaches the webview.
//! - [`spawn`]: one `/ws/me` session per server, like a room socket (`room.rs`): the bearer and
//!   client version on the upgrade; a WebSocket ping every 20 s and 60 s of silence drops it;
//!   reconnect with [`ReconnectBackoff`]; maintenance (503, close 4503) parks and polls
//!   `/maintenance`; 426 / close 1008 and 401 end it. Every JSON text frame the server sends
//!   is handed on as is; the session adds `{"type":"_status",…}` frames of its own (connected,
//!   reconnecting, maintenance, ended), so the webview knows when to catch up.
//!
//! flowform-server's messaging events carry no sequence and the server keeps no backlog, so
//! after any reconnect the webview refetches (ChatForm's own catch-up on a new `hello`).

use std::time::{Duration, Instant};

use flowform_protocol::CLIENT_VERSION_HEADER;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use flowform_protocol::maintenance::MAINTENANCE_CLOSE_CODE;

use super::backoff::ReconnectBackoff;
use super::http::{classify, http_headers, FlowformHttp, Gate};
use super::room::{tls_connector, ACTIVITY_TIMEOUT, PING_INTERVAL};
use super::service::ShellError;
use super::{SessionToken, CLIENT_VERSION};

/// Why a connect attempt or a connection ended (the room socket's reasons, kept apart from it).
#[derive(Debug)]
enum Stop {
    Retry(String),
    Maintenance,
    Gate(Gate),
    Closed,
}

/// The server's close frame: maintenance and the minimum-version gate are said, anything else retries.
fn closed_frame(close: Option<tungstenite::protocol::CloseFrame>) -> Stop {
    use tungstenite::protocol::frame::coding::CloseCode;
    let Some(frame) = close else {
        return Stop::Retry("closed".into());
    };
    match frame.code {
        CloseCode::Library(c) if c == MAINTENANCE_CLOSE_CODE => Stop::Maintenance,
        CloseCode::Policy => Stop::Gate(Gate::UpdateRequired { min: None }),
        other => Stop::Retry(format!("closed {other}: {}", frame.reason)),
    }
}

const MAINTENANCE_POLL: Duration = Duration::from_secs(30);
/// A request body the webview may send (a message is at most 4000 characters on the server).
pub const MAX_CALL_BODY: usize = 64 * 1024;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// One messaging request from the webview.
#[derive(Debug, Clone, Deserialize)]
pub struct ChatCall {
    pub method: String,
    /// The path and query, e.g. `/me/conversations?kind=all`.
    pub path: String,
    #[serde(default)]
    pub body: Option<Value>,
}

/// The server's answer, whatever its status (the webview words a 4xx itself). Gates (426,
/// maintenance, 401) are errors instead, like every other call.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChatAnswer {
    pub status: u16,
    /// The JSON body; `null` when empty (204); `{"error": <text>}` when the body isn't JSON.
    pub body: Value,
}

/// A path segment: an id (hex or uuid, with or without dashes) or a reaction name.
fn segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Whether the webview may make this request. Path segments and the query are a strict
/// alphabet, so nothing can climb out of `/me/` (no `..`, `%2f`, `//`, `@` or `#`).
pub fn allowed(method: &str, path_and_query: &str) -> bool {
    let (path, query) = match path_and_query.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (path_and_query, None),
    };
    if let Some(q) = query {
        if q.len() > 256
            || !q
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'=' | b'&' | b'_' | b'-'))
        {
            return false;
        }
    }
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    let parts: Vec<&str> = rest.split('/').collect();
    if !parts.iter().all(|p| segment(p)) {
        return false;
    }
    let m = method;
    match parts.as_slice() {
        ["me", "message-contacts"] => m == "GET",
        // what the server's messaging has (edit, delete, the after cursor); 404 on older servers
        ["me", "messaging", "capabilities"] => m == "GET",
        ["me", "conversations"] => matches!(m, "GET" | "POST"),
        ["me", "conversations", _] => matches!(m, "GET" | "PATCH"),
        ["me", "conversations", _, "members"] => matches!(m, "GET" | "POST"),
        ["me", "conversations", _, "members", _] => m == "DELETE",
        ["me", "conversations", _, "join" | "leave" | "archive" | "read"] => m == "POST",
        ["me", "conversations", _, "messages"] => matches!(m, "GET" | "POST"),
        // edit and delete (a server whose capabilities list them; others answer 404/405)
        ["me", "conversations", _, "messages", _] => matches!(m, "PATCH" | "DELETE"),
        ["me", "conversations", _, "messages", _, "thread"] => m == "GET",
        ["me", "conversations", _, "messages", _, "reactions", _] => {
            matches!(m, "PUT" | "DELETE")
        }
        _ => false,
    }
}

/// Makes `call` with `token`, after [`allowed`] says it may.
pub async fn call(
    http: &FlowformHttp,
    token: &SessionToken,
    call: &ChatCall,
) -> Result<ChatAnswer, ShellError> {
    let method = call.method.to_ascii_uppercase();
    if !allowed(&method, &call.path) {
        return Err(ShellError::Invalid {
            message: format!("not a messaging route: {method} {}", call.path),
        });
    }
    if let Some(body) = &call.body {
        if serde_json::to_vec(body).map_or(true, |b| b.len() > MAX_CALL_BODY) {
            return Err(ShellError::Invalid {
                message: "the request is too large".into(),
            });
        }
    }
    let method =
        reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| ShellError::Invalid {
            message: "bad method".into(),
        })?;
    let (status, headers, bytes) = http
        .request_raw(method, &call.path, call.body.as_ref(), token)
        .await?;
    if let Some(gate) = gate_of(status, &headers) {
        return Err(gate.into());
    }
    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or_else(|_| {
            serde_json::json!({ "error": String::from_utf8_lossy(&bytes).chars().take(400).collect::<String>() })
        })
    };
    Ok(ChatAnswer { status, body })
}

/// The refusals that are the shell's to show (update, maintenance, signed out). Anything else
/// (403, 404, 409, 400) is the conversation's answer, worded by the webview.
fn gate_of(status: u16, headers: &http_headers::Map) -> Option<Gate> {
    match classify(status, headers) {
        Some(Gate::RoomUnavailable(_)) | None => None,
        Some(g) => Some(g),
    }
}

// ---------- the /ws/me socket ----------

/// What the session tells the webview besides the server's own frames.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StatusFrame {
    #[serde(rename = "type")]
    pub kind: &'static str,
    /// connecting · live · reconnecting · maintenance · ended · closed
    pub status: &'static str,
    pub detail: Option<String>,
    pub gate: Option<ShellError>,
}

fn status_frame(status: &'static str, detail: Option<String>, gate: Option<ShellError>) -> String {
    serde_json::to_string(&StatusFrame {
        kind: "_status",
        status,
        detail,
        gate,
    })
    .expect("status frames serialize")
}

enum Command {
    Send(String),
    Close,
}

/// The app's side of a running `/ws/me` session (a clone closes the same session).
#[derive(Clone)]
pub struct ChatSocketHandle {
    cmd: mpsc::UnboundedSender<Command>,
}

impl ChatSocketHandle {
    /// Sends a client frame (typing). Only `{"type":"typing", …}` frames are passed on.
    pub fn send(&self, frame: &Value) -> Result<(), ShellError> {
        let ok = frame.get("type").and_then(Value::as_str) == Some("typing")
            && frame.as_object().is_some_and(|o| {
                o.len() <= 4 && serde_json::to_vec(o).map_or(0, |b| b.len()) < 512
            });
        if !ok {
            return Err(ShellError::Invalid {
                message: "only typing frames go on the messages socket".into(),
            });
        }
        let _ = self.cmd.send(Command::Send(frame.to_string()));
        Ok(())
    }

    pub fn close(&self) {
        let _ = self.cmd.send(Command::Close);
    }
}

/// `ws(s)://…/ws/me`.
pub fn socket_url(http: &FlowformHttp) -> url::Url {
    let mut url = http.base().join("/ws/me").expect("valid path");
    let scheme = if http.base().scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    url.set_scheme(scheme).expect("ws scheme");
    url
}

/// Starts a session; every frame (the server's JSON, and [`StatusFrame`]s) arrives on the
/// receiver as one JSON string.
pub fn spawn(
    http: FlowformHttp,
    token: SessionToken,
) -> (ChatSocketHandle, mpsc::UnboundedReceiver<String>) {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (ev_tx, ev_rx) = mpsc::unbounded_channel();
    let session = Session {
        http,
        token,
        cmd: cmd_rx,
        events: ev_tx,
        backoff: ReconnectBackoff::default(),
    };
    tokio::spawn(session.run());
    (ChatSocketHandle { cmd: cmd_tx }, ev_rx)
}

struct Session {
    http: FlowformHttp,
    token: SessionToken,
    cmd: mpsc::UnboundedReceiver<Command>,
    events: mpsc::UnboundedSender<String>,
    backoff: ReconnectBackoff,
}

impl Session {
    fn emit(&self, frame: String) -> bool {
        self.events.send(frame).is_ok()
    }

    fn status(&self, status: &'static str, detail: Option<String>, gate: Option<ShellError>) {
        self.emit(status_frame(status, detail, gate));
    }

    async fn run(mut self) {
        let mut reconnect = false;
        let mut last_error = String::new();
        loop {
            if reconnect {
                let delay = self.backoff.next_attempt();
                self.status(
                    "reconnecting",
                    Some(format!("in {} ms: {last_error}", delay.as_millis())),
                    None,
                );
                if self.idle(delay).await.is_err() {
                    return self.status("closed", None, None);
                }
            }
            self.status("connecting", None, None);
            let stop = match self.connect().await {
                Ok(socket) => {
                    self.backoff.connection_installed(Instant::now());
                    self.status("live", None, None);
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
                    self.status("maintenance", None, Some(ShellError::Maintenance));
                    if self.park().await.is_err() {
                        return self.status("closed", None, None);
                    }
                    self.backoff.reset();
                    reconnect = true;
                }
                Stop::Gate(g) => return self.status("ended", Some(g.to_string()), Some(g.into())),
                Stop::Closed => return self.status("closed", None, None),
            }
        }
    }

    /// Waits `delay` while disconnected; `Err` when the app closed the session. A typing frame
    /// sent meanwhile is dropped (it would be stale by the time the socket is back).
    async fn idle(&mut self, delay: Duration) -> Result<(), ()> {
        let sleep = tokio::time::sleep(delay);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                () = &mut sleep => return Ok(()),
                cmd = self.cmd.recv() => match cmd {
                    Some(Command::Send(_)) => {}
                    Some(Command::Close) | None => return Err(()),
                },
            }
        }
    }

    async fn park(&mut self) -> Result<(), ()> {
        loop {
            let jitter = 0.8 + 0.4 * (uuid::Uuid::new_v4().as_bytes()[0] as f64 / 255.0);
            self.idle(MAINTENANCE_POLL.mul_f64(jitter)).await?;
            if let Ok(false) = self.http.maintenance_active().await {
                return Ok(());
            }
        }
    }

    async fn connect(&self) -> Result<Socket, Stop> {
        let url = socket_url(&self.http);
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(|e| Stop::Retry(e.to_string()))?;
        let headers = request.headers_mut();
        let bearer = HeaderValue::from_str(&self.token.bearer()).expect("ascii bearer");
        headers.insert("authorization", bearer);
        headers.insert(
            CLIENT_VERSION_HEADER,
            HeaderValue::from_static(CLIENT_VERSION),
        );
        let connector = tls_connector().map_err(Stop::Retry)?;
        match tokio_tungstenite::connect_async_tls_with_config(
            request,
            None,
            false,
            Some(connector),
        )
        .await
        {
            Ok((socket, _response)) => Ok(socket),
            Err(tungstenite::Error::Http(response)) => {
                let status = response.status().as_u16();
                let headers =
                    http_headers::Map::new(response.headers().iter().map(|(k, v)| {
                        (k.as_str().to_owned(), v.to_str().unwrap_or("").to_owned())
                    }));
                Err(match classify(status, &headers) {
                    Some(Gate::Maintenance) => Stop::Maintenance,
                    // 403: a viewer can't open the messages socket; that doesn't change by retrying
                    Some(g) => Stop::Gate(g),
                    None => Stop::Retry(format!("upgrade refused: HTTP {status}")),
                })
            }
            Err(e) => Err(Stop::Retry(e.to_string())),
        }
    }

    async fn drive(&mut self, mut ws: Socket) -> Stop {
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
                    match frame {
                        Message::Text(text) => {
                            // only JSON objects with a type go on; junk is dropped
                            let ok = serde_json::from_str::<Value>(text.as_str())
                                .ok()
                                .is_some_and(|v| v.get("type").and_then(Value::as_str).is_some());
                            if ok && !self.emit(text.as_str().to_owned()) {
                                let _ = ws.close(None).await;
                                return Stop::Closed;
                            }
                        }
                        Message::Close(close) => return closed_frame(close),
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
                    Some(Command::Send(text)) => {
                        if let Err(e) = ws.send(Message::Text(text.into())).await {
                            return Stop::Retry(e.to_string());
                        }
                    }
                    Some(Command::Close) | None => {
                        let _ = ws.close(None).await;
                        return Stop::Closed;
                    }
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_allow_list() {
        let c = "fa136ba86dac4378a128ac6c497389d2";
        let m = "52214607-2f88-4a17-9236-eb1d3e37a1dd";
        for (method, path) in [
            ("GET", "/me/message-contacts".to_string()),
            ("GET", "/me/conversations?kind=all".into()),
            ("POST", "/me/conversations".into()),
            ("GET", format!("/me/conversations/{c}")),
            ("PATCH", format!("/me/conversations/{c}")),
            ("GET", format!("/me/conversations/{c}/members?limit=100")),
            ("POST", format!("/me/conversations/{c}/members")),
            ("DELETE", format!("/me/conversations/{c}/members/{c}")),
            ("POST", format!("/me/conversations/{c}/join")),
            ("POST", format!("/me/conversations/{c}/leave")),
            ("POST", format!("/me/conversations/{c}/archive")),
            ("POST", format!("/me/conversations/{c}/read")),
            (
                "GET",
                format!("/me/conversations/{c}/messages?before=12&limit=50"),
            ),
            ("POST", format!("/me/conversations/{c}/messages")),
            ("GET", "/me/messaging/capabilities".to_string()),
            ("PATCH", format!("/me/conversations/{c}/messages/{m}")),
            ("DELETE", format!("/me/conversations/{c}/messages/{m}")),
            (
                "GET",
                format!("/me/conversations/{c}/messages/{m}/thread?limit=100"),
            ),
            (
                "PUT",
                format!("/me/conversations/{c}/messages/{m}/reactions/thumbs-up"),
            ),
            (
                "DELETE",
                format!("/me/conversations/{c}/messages/{m}/reactions/thumbs-up"),
            ),
        ] {
            assert!(allowed(method, &path), "{method} {path}");
        }
        for (method, path) in [
            ("GET", "/auth/me".to_string()),
            ("POST", "/auth/logout".into()),
            ("GET", "/admin/users".into()),
            ("GET", "/rooms".into()),
            ("GET", "/me/files".into()),
            ("DELETE", "/me/conversations".into()),
            ("DELETE", format!("/me/conversations/{c}")),
            ("PUT", format!("/me/conversations/{c}/messages/{m}")),
            ("POST", "/me/messaging/capabilities".into()),
            ("GET", format!("/me/conversations/{c}/../../admin/users")),
            ("GET", format!("/me/conversations/{c}/%2e%2e/admin")),
            ("GET", "/me/conversations/a/b/c/d/e/f/g".into()),
            ("GET", "//evil.test/me/conversations".into()),
            ("GET", "me/conversations".into()),
            ("GET", "https://evil.test/me/conversations".into()),
            ("GET", "/me/conversations?next=https://evil.test".into()),
            ("GET", "/me/conversations?kind=all#frag".into()),
            (
                "GET",
                format!("/me/conversations/{c}/messages/{m}/reactions/a%2fb"),
            ),
            ("GET", "/me//conversations".into()),
            ("POST", format!("/me/conversations/{c}/foundation-actions")),
        ] {
            assert!(!allowed(method, &path), "{method} {path}");
        }
    }

    #[test]
    fn only_typing_goes_on_the_socket() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let h = ChatSocketHandle { cmd: tx };
        assert!(h
            .send(&serde_json::json!({"type": "typing", "conversation_id": "c", "thread_root_message_id": null}))
            .is_ok());
        assert!(matches!(rx.try_recv(), Ok(Command::Send(_))));
        assert!(h
            .send(&serde_json::json!({"type": "message_created"}))
            .is_err());
        assert!(h.send(&serde_json::json!("typing")).is_err());
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn status_frames_and_the_socket_url() {
        let v: Value = serde_json::from_str(&status_frame(
            "ended",
            Some("x".into()),
            Some(ShellError::SignedOut),
        ))
        .unwrap();
        assert_eq!(v["type"], "_status");
        assert_eq!(v["status"], "ended");
        assert_eq!(v["gate"]["kind"], "signedOut");
        let http = FlowformHttp::new(url::Url::parse("https://example.test").unwrap()).unwrap();
        assert_eq!(socket_url(&http).as_str(), "wss://example.test/ws/me");
        let http = FlowformHttp::new(url::Url::parse("http://127.0.0.1:9").unwrap()).unwrap();
        assert_eq!(socket_url(&http).as_str(), "ws://127.0.0.1:9/ws/me");
    }

    #[test]
    fn gates_are_only_the_shells() {
        let h = |pairs: &[(&str, &str)]| {
            http_headers::Map::new(pairs.iter().map(|(k, v)| ((*k).into(), (*v).into())))
        };
        assert_eq!(gate_of(404, &h(&[])), None);
        assert_eq!(gate_of(403, &h(&[])), None);
        assert_eq!(gate_of(409, &h(&[])), None);
        assert_eq!(gate_of(401, &h(&[])), Some(Gate::SessionRejected));
        assert_eq!(
            gate_of(503, &h(&[("x-flowform-maintenance", "1")])),
            Some(Gate::Maintenance)
        );
        assert!(matches!(
            gate_of(426, &h(&[])),
            Some(Gate::UpdateRequired { .. })
        ));
    }

    /// A stand-in `/ws/me`: checks the upgrade's bearer and version, sends a server frame and a
    /// junk frame, then drops the connection; the session reconnects and hears the next one.
    async fn next(rx: &mut mpsc::UnboundedReceiver<String>) -> String {
        tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .expect("a frame in time")
            .expect("open")
    }

    #[tokio::test]
    #[allow(clippy::result_large_err)] // tungstenite's handshake callback returns its own Response
    async fn the_socket_hands_frames_on_and_reconnects() {
        use std::sync::{Arc, Mutex};
        use tokio::net::TcpListener;
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

        super::super::http::install_crypto_provider();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = url::Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let token = SessionToken::from_uuid(uuid::Uuid::new_v4());
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        let seen2 = seen.clone();
        tokio::spawn(async move {
            for round in 0..2 {
                let (stream, _) = listener.accept().await.unwrap();
                let seen = seen2.clone();
                let cb = move |req: &Request, res: Response| {
                    let auth = req
                        .headers()
                        .get("authorization")
                        .map(|v| v.to_str().unwrap().to_owned());
                    let version = req
                        .headers()
                        .get(CLIENT_VERSION_HEADER)
                        .map(|v| v.to_str().unwrap().to_owned());
                    seen.lock().unwrap().push(format!(
                        "{} {:?} {:?}",
                        req.uri().path(),
                        auth,
                        version
                    ));
                    Ok(res)
                };
                let mut ws = tokio_tungstenite::accept_hdr_async(stream, cb)
                    .await
                    .unwrap();
                ws.send(Message::Text(
                    format!(r#"{{"type":"message_created","n":{round}}}"#).into(),
                ))
                .await
                .unwrap();
                ws.send(Message::Text("not json".into())).await.unwrap();
                ws.send(Message::Text(r#"{"no":"type"}"#.into()))
                    .await
                    .unwrap();
                if round == 0 {
                    drop(ws); // the connection is lost
                } else {
                    // the app sends typing, then closes
                    while let Some(Ok(m)) = ws.next().await {
                        if let Message::Text(t) = m {
                            ws.send(Message::Text(
                                format!(r#"{{"type":"echo","got":{}}}"#, t.as_str()).into(),
                            ))
                            .await
                            .unwrap();
                        }
                    }
                }
            }
        });

        let http = FlowformHttp::new(base).unwrap();
        let (handle, mut rx) = spawn(http, token);
        let mut frames = Vec::new();
        // connecting, live, the frame, (junk dropped), reconnecting, connecting, live, the frame
        while frames
            .iter()
            .filter(|f: &&Value| f["type"] == "message_created")
            .count()
            < 2
        {
            frames.push(serde_json::from_str::<Value>(&next(&mut rx).await).unwrap());
        }
        let kinds: Vec<String> = frames
            .iter()
            .map(|f| {
                f["status"].as_str().map_or_else(
                    || f["type"].as_str().unwrap().to_owned(),
                    |s| format!("_{s}"),
                )
            })
            .collect();
        assert_eq!(
            kinds,
            [
                "_connecting",
                "_live",
                "message_created",
                "_reconnecting",
                "_connecting",
                "_live",
                "message_created"
            ],
            "{frames:?}"
        );
        handle
            .send(&serde_json::json!({"type": "typing", "conversation_id": "c"}))
            .unwrap();
        let echo: Value = serde_json::from_str(&next(&mut rx).await).unwrap();
        assert_eq!(echo["type"], "echo");
        assert_eq!(echo["got"]["conversation_id"], "c");
        handle.close();
        let last: Value = serde_json::from_str(&next(&mut rx).await).unwrap();
        assert_eq!(last["status"], "closed");
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 2);
        let bearer = format!("Some({:?})", token.bearer());
        assert!(
            seen.iter().all(|l| l.starts_with("/ws/me ")
                && l.contains(&bearer)
                && l.contains(CLIENT_VERSION)),
            "{seen:?}"
        );
    }
}
