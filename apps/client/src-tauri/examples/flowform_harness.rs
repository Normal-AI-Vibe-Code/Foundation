//! The e2e harness: the app's real Rust backend (`flowform::service::FlowformService`, the
//! code behind the Tauri commands) served to a test browser, so Playwright can drive the
//! frontend in Chromium while every request to flowform-server still goes from Rust.
//!
//! `POST /invoke` with `{"cmd": "<tauri command>", "args": {...}}` answers
//! `{"ok": <value>}` or `{"err": <ShellError>}`, exactly what the command returns to the
//! webview. The e2e's page shim (`apps/client/e2e/flowform/tauriShim.ts`) forwards
//! `window.__TAURI_INTERNALS__.invoke` here through Playwright, so no CORS is involved and
//! the session token stays in this process.
//!
//! Tokens live in a [`MemoryStore`]: the harness never touches the OS keychain (the keychain
//! wrapper has its own unit tests). Listens on 127.0.0.1 only; prints
//! `HARNESS_READY http://127.0.0.1:<port>` once it does.
//!
//! Channels (the messages socket, `flowform_chat_open`) are served by long-poll: the page shim
//! passes the channel as Tauri serializes it (`"__CHANNEL__:<id>"`), and polls
//! `GET /channel?id=<id>` for what the Rust side sent it, in order.
//!
//! ```text
//! FLOWFORM_HARNESS_PORT=0 cargo run --example flowform_harness
//! ```

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri_app_lib::flowform::chat::ChatCall;
use tauri_app_lib::flowform::keychain::{MemoryStore, SessionKeychain};
use tauri_app_lib::flowform::parse_server;
use tauri_app_lib::flowform::service::{FlowformService, ShellError};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;

const MAX_BODY: usize = 256 * 1024;

/// What the Rust side sent each channel, waiting for the page to poll it.
#[derive(Default)]
struct Channels {
    queues: Mutex<HashMap<String, VecDeque<String>>>,
    ready: Notify,
}

impl Channels {
    fn push(&self, id: &str, frame: String) {
        self.queues
            .lock()
            .unwrap()
            .entry(id.to_owned())
            .or_default()
            .push_back(frame);
        self.ready.notify_waiters();
    }

    /// Everything queued for `id`, waiting up to 20 s for the first.
    async fn take(&self, id: &str) -> Vec<String> {
        let until = tokio::time::Instant::now() + Duration::from_secs(20);
        loop {
            let notified = self.ready.notified();
            {
                let mut q = self.queues.lock().unwrap();
                if let Some(queue) = q.get_mut(id) {
                    if !queue.is_empty() {
                        return queue.drain(..).collect();
                    }
                }
            }
            if tokio::time::timeout_at(until, notified).await.is_err() {
                return Vec::new();
            }
        }
    }
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    tauri_app_lib::flowform::http::install_crypto_provider();
    let port: u16 = std::env::var("FLOWFORM_HARNESS_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(0);
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    println!("HARNESS_READY http://{}", listener.local_addr()?);
    let service = Arc::new(FlowformService::new(SessionKeychain::new(Arc::new(
        MemoryStore::default(),
    ))));
    let channels = Arc::new(Channels::default());
    loop {
        let (stream, _) = listener.accept().await?;
        let service = service.clone();
        let channels = channels.clone();
        tokio::spawn(async move {
            let _ = serve(stream, service, channels).await;
        });
    }
}

async fn serve(
    mut stream: TcpStream,
    service: Arc<FlowformService>,
    channels: Arc<Channels>,
) -> std::io::Result<()> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 || buf.len() + n > MAX_BODY {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let request_line = head.lines().next().unwrap_or("").to_owned();
    let length: usize = head
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("content-length")
                .then(|| v.trim().parse().ok())?
        })
        .unwrap_or(0);
    if length > MAX_BODY {
        return respond(&mut stream, 413, &json!({"error": "too large"})).await;
    }
    while buf.len() < head_end + length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    if request_line.starts_with("GET /health ") {
        return respond(&mut stream, 200, &json!({"ok": true})).await;
    }
    if let Some(rest) = request_line.strip_prefix("GET /channel?id=") {
        let id = rest.split(' ').next().unwrap_or("").to_owned();
        let frames = channels.take(&id).await;
        return respond(&mut stream, 200, &json!({ "frames": frames })).await;
    }
    if !request_line.starts_with("POST /invoke ") {
        return respond(&mut stream, 404, &json!({"error": "not found"})).await;
    }
    let body: Value =
        serde_json::from_slice(&buf[head_end..head_end + length]).unwrap_or(Value::Null);
    let cmd = body["cmd"].as_str().unwrap_or("").to_owned();
    let args = body["args"].clone();
    let answer = match invoke(&service, &channels, &cmd, &args).await {
        Ok(v) => json!({ "ok": v }),
        Err(e) => json!({ "err": e }),
    };
    respond(&mut stream, 200, &answer).await
}

fn arg(args: &Value, camel: &str, snake: &str) -> Option<String> {
    args.get(camel)
        .or_else(|| args.get(snake))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

async fn invoke(
    service: &FlowformService,
    channels: &Arc<Channels>,
    cmd: &str,
    args: &Value,
) -> Result<Value, ShellError> {
    let server = || {
        let raw = arg(args, "server", "server").unwrap_or_default();
        parse_server(&raw).map_err(|message| ShellError::Invalid { message })
    };
    let value = match cmd {
        "flowform_sign_in_begin" => json!(
            service
                .sign_in_begin(&server()?, arg(args, "loginHint", "login_hint"))
                .await?
        ),
        "flowform_sign_in_poll" => {
            json!(service.sign_in_poll(&arg(args, "poll", "poll").unwrap_or_default()))
        }
        "flowform_sign_in_cancel" => {
            service.sign_in_cancel();
            Value::Null
        }
        "flowform_session" => json!(service.session(&server()?).await?),
        "flowform_list_rooms" => json!(service.rooms(&server()?).await?),
        "flowform_sign_out" => json!(service.sign_out(&server()?).await?),
        "flowform_chat_call" => {
            let call: ChatCall =
                serde_json::from_value(args["call"].clone()).map_err(|e| ShellError::Invalid {
                    message: e.to_string(),
                })?;
            json!(service.chat_call(&server()?, &call).await?)
        }
        "flowform_chat_open" => {
            let id = arg(args, "channel", "channel")
                .and_then(|c| c.strip_prefix("__CHANNEL__:").map(str::to_owned))
                .ok_or_else(|| ShellError::Invalid {
                    message: "no channel".into(),
                })?;
            let channels = channels.clone();
            service.open_chat_socket(&server()?, move |frame| {
                channels.push(&id, frame);
                true
            })?;
            Value::Null
        }
        "flowform_chat_send" => {
            service.chat_socket_send(&args["frame"])?;
            Value::Null
        }
        "flowform_chat_close" => {
            service.close_chat_socket();
            Value::Null
        }
        // the app writes these to chat.log; the harness prints them (the e2e reads the page's lines)
        "flowform_chat_log" => {
            eprintln!("chat.log page {}", args["line"].as_str().unwrap_or(""));
            Value::Null
        }
        "flowform_close_room" => {
            service.close_room(&arg(args, "room", "room").unwrap_or_default());
            Value::Null
        }
        other => {
            return Err(ShellError::Invalid {
                message: format!("the harness doesn't serve {other}"),
            })
        }
    };
    Ok(value)
}

async fn respond(stream: &mut TcpStream, status: u16, body: &Value) -> std::io::Result<()> {
    let body = body.to_string();
    let head = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.shutdown().await
}
