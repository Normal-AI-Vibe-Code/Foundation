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
//! Rooms: `flowform_open_room` opens the room in the service as the app does, and its binary
//! frames wait in a queue that `GET /room-frames?stream=<id>` drains (`{"frames": [<hex>…]}`); the
//! shim hands each to the page's Tauri channel as an ArrayBuffer, in order.
//!
//! Tokens live in a [`MemoryStore`]: the harness never touches the OS keychain (the keychain
//! wrapper has its own unit tests). Listens on 127.0.0.1 only; prints
//! `HARNESS_READY http://127.0.0.1:<port>` once it does.
//!
//! ```text
//! FLOWFORM_HARNESS_PORT=0 cargo run --example flowform_harness
//! ```

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri_app_lib::flowform::keychain::{MemoryStore, SessionKeychain};
use tauri_app_lib::flowform::parse_server;
use tauri_app_lib::flowform::service::{FlowformService, ShellError};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const MAX_BODY: usize = 64 * 1024;

/// Room frames waiting for the page, by stream id (one per `flowform_open_room`).
type Frames = Arc<Mutex<HashMap<u64, Vec<Vec<u8>>>>>;

struct Harness {
    service: FlowformService,
    frames: Frames,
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
    let service = Arc::new(Harness {
        service: FlowformService::new(SessionKeychain::new(Arc::new(MemoryStore::default()))),
        frames: Frames::default(),
    });
    loop {
        let (stream, _) = listener.accept().await?;
        let service = service.clone();
        tokio::spawn(async move {
            let _ = serve(stream, service).await;
        });
    }
}

async fn serve(mut stream: TcpStream, service: Arc<Harness>) -> std::io::Result<()> {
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
    if let Some(rest) = request_line.strip_prefix("GET /room-frames?stream=") {
        let room: u64 = rest.split(' ').next().unwrap_or("").parse().unwrap_or(0);
        let frames = service
            .frames
            .lock()
            .unwrap()
            .get_mut(&room)
            .map(std::mem::take)
            .unwrap_or_default();
        let hex: Vec<String> = frames.iter().map(|f| to_hex(f)).collect();
        return respond(&mut stream, 200, &json!({ "frames": hex })).await;
    }
    if !request_line.starts_with("POST /invoke ") {
        return respond(&mut stream, 404, &json!({"error": "not found"})).await;
    }
    let body: Value =
        serde_json::from_slice(&buf[head_end..head_end + length]).unwrap_or(Value::Null);
    let cmd = body["cmd"].as_str().unwrap_or("").to_owned();
    let args = body["args"].clone();
    let answer = match invoke(&service, &cmd, &args).await {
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

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

async fn invoke(harness: &Harness, cmd: &str, args: &Value) -> Result<Value, ShellError> {
    let service = &harness.service;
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
        "flowform_open_room" => {
            let room = arg(args, "room", "room").unwrap_or_default();
            let frames = harness.frames.clone();
            // frames queue under the stream's id, known only once it opens: until then, under a
            // slot of their own that the id then takes over
            let slot = Arc::new(Mutex::new(None::<u64>));
            let early: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
            let (s, e) = (slot.clone(), early.clone());
            let id = service.open_room(
                &server()?,
                &room,
                arg(args, "displayName", "display_name"),
                move |bytes| match *s.lock().unwrap() {
                    None => {
                        e.lock().unwrap().push(bytes);
                        true
                    }
                    Some(id) => match frames.lock().unwrap().get_mut(&id) {
                        Some(q) => {
                            q.push(bytes);
                            true
                        }
                        None => false,
                    },
                },
            )?;
            {
                let mut slot = slot.lock().unwrap();
                harness
                    .frames
                    .lock()
                    .unwrap()
                    .insert(id, std::mem::take(&mut *early.lock().unwrap()));
                *slot = Some(id);
            }
            json!(id)
        }
        // the app writes these to chat.log; the harness prints them (the e2e reads the page's lines)
        "flowform_chat_log" => {
            eprintln!("chat.log page {}", args["line"].as_str().unwrap_or(""));
            Value::Null
        }
        "flowform_close_room" => {
            let stream = args.get("stream").and_then(Value::as_u64).unwrap_or(0);
            service.close_room(stream);
            harness.frames.lock().unwrap().remove(&stream);
            Value::Null
        }
        "flowform_media_url" => json!(
            service
                .media_url(&server()?, &arg(args, "key", "key").unwrap_or_default())
                .await?
        ),
        "flowform_asset_url" => json!(
            service
                .asset_url(
                    &server()?,
                    &arg(args, "room", "room").unwrap_or_default(),
                    &arg(args, "fileId", "file_id").unwrap_or_default(),
                    &arg(args, "role", "role").unwrap_or_default(),
                )
                .await?
        ),
        "flowform_ping" => json!(service.ping(&server()?).await?),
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
