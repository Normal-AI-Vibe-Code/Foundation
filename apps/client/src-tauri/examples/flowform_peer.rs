//! A second client in a room, speaking the protocol Electron (flowform-desktop) speaks: the
//! Flowform room document, with the layout lease a Flowform writer declares (`plane-v1`, the room
//! epoch, `frame-lattice-v1`). For the M2 hands-on and e2e checks only; it is not the app.
//!
//! ```text
//! FLOWFORM_SERVER=http://127.0.0.1:<port> cargo run --example flowform_peer -- \
//!     --as editor@flowform.test [--name "Electron peer"] [--edit "new text"] [--hold <secs>]
//! FLOWFORM_SERVER=… cargo run --example flowform_peer -- --as viewer@flowform.test --write "x"
//! ```
//!
//! - `--edit <text>`: rewrite the seed's text card ("Seeded text") to `<text>` in the Flowform
//!   document. On a server in live mode (`FLOWFORM_BOARD_V6_SOURCE=live`) the app's board shows
//!   it within about 150 ms.
//! - `--write <text>`: the same edit, sent whatever this account may do. As the viewer, the
//!   server drops it: the example then reads the room again on a fresh socket and reports whether
//!   the text changed (it must not).
//! - `--name <name>` and `--hold <secs>`: stay in the room that long with that presence, so the
//!   app shows a second peer.
//!
//! Signs in through the dev sign-in's loopback flow, like the app. Prints no token or content
//! beyond the text it was asked to write.

use std::time::Duration;

use flowform_protocol::{decode, encode, ClientMsg, Presence, ServerMsg, CLIENT_VERSION_HEADER};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tauri_app_lib::flowform::auth::{self, SignInOptions};
use tauri_app_lib::flowform::http::FlowformHttp;
use tauri_app_lib::flowform::room::apply_v2;
use tauri_app_lib::flowform::{SessionToken, CLIENT_VERSION};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use url::Url;
use yrs::types::ToJson;
use yrs::updates::encoder::Encode;
use yrs::{Any, Doc, Map, MapRef, Out, ReadTxn, Transact, WriteTxn};

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

const TEXT_CARD: &str = "Seeded text";

#[derive(Deserialize)]
struct Epoch {
    epoch: i64,
}

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("FAILED: {e}");
        std::process::exit(1);
    }
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

async fn run() -> Result<(), String> {
    tauri_app_lib::flowform::http::install_crypto_provider();
    let server = std::env::var("FLOWFORM_SERVER").map_err(|_| "set FLOWFORM_SERVER")?;
    let server = Url::parse(&server).map_err(|e| e.to_string())?;
    let room = std::env::var("FLOWFORM_ROOM").unwrap_or_else(|_| "dev-every-kind".into());
    let args: Vec<String> = std::env::args().collect();
    let email = arg(&args, "--as").unwrap_or_else(|| "editor@flowform.test".into());
    let name = arg(&args, "--name").unwrap_or_else(|| "Electron peer".into());
    let edit = arg(&args, "--edit").or_else(|| arg(&args, "--write"));
    let hold: u64 = arg(&args, "--hold")
        .map(|s| s.parse().map_err(|_| "--hold takes seconds"))
        .transpose()?
        .unwrap_or(0);

    let token = sign_in(&server, &email).await?;
    let http = FlowformHttp::new(server.clone()).map_err(|e| e.to_string())?;
    let epoch: Epoch = http
        .get_json(&format!("/rooms/{room}/layout-epoch"), Some(&token))
        .await
        .map_err(|e| format!("layout epoch: {e}"))?;
    println!(
        "{email}: signed in; room {room}, layout epoch {}",
        epoch.epoch
    );

    let (mut ws, doc) = join(&http, &room, &token, epoch.epoch, &name).await?;
    let before = text_of(&doc)?;
    println!("{email}: joined as {name:?}; the text card reads {before:?}");

    if let Some(text) = &edit {
        let update = set_text(&doc, text)?;
        send(&mut ws, &ClientMsg::DocUpdate { update }).await?;
        println!("{email}: sent an edit of the text card: {text:?}");
        // a moment for the server to take it (or drop it)
        tokio::time::sleep(Duration::from_millis(800)).await;
        let (mut check, fresh) = join(&http, &room, &token, epoch.epoch, "check").await?;
        let after = text_of(&fresh)?;
        let _ = send(&mut check, &ClientMsg::Bye).await;
        let landed = after == *text;
        println!("{email}: a fresh socket reads {after:?}; the edit is in the room: {landed}");
        println!("RESULT edit_landed={landed}");
    }
    if hold > 0 {
        println!("{email}: holding {hold} s");
        let until = tokio::time::Instant::now() + Duration::from_secs(hold);
        while let Ok(frame) = tokio::time::timeout_at(until, ws.next()).await {
            if frame.is_none() {
                break;
            }
        }
    }
    let _ = send(&mut ws, &ClientMsg::Bye).await;
    let _ = ws.close(None).await;
    println!("OK");
    Ok(())
}

/// Opens the Flowform document as Electron does and returns it synced.
async fn join(
    http: &FlowformHttp,
    room: &str,
    token: &SessionToken,
    epoch: i64,
    name: &str,
) -> Result<(Socket, Doc), String> {
    let url = http.room_socket_url(room);
    let mut req = url
        .as_str()
        .into_client_request()
        .map_err(|e| e.to_string())?;
    let h = req.headers_mut();
    h.insert(
        "authorization",
        HeaderValue::from_str(&token.bearer()).unwrap(),
    );
    h.insert(
        CLIENT_VERSION_HEADER,
        HeaderValue::from_static(CLIENT_VERSION),
    );
    if epoch > 0 {
        h.insert(
            "x-flowform-board-capability",
            HeaderValue::from_static("plane-v1"),
        );
        h.insert(
            "x-flowform-room-epoch",
            HeaderValue::from_str(&epoch.to_string()).unwrap(),
        );
        h.insert(
            "x-flowform-frame-capability",
            HeaderValue::from_static("frame-lattice-v1"),
        );
    }
    let (mut ws, _) = tokio_tungstenite::connect_async(req)
        .await
        .map_err(|e| format!("connect: {e}"))?;
    let doc = Doc::new();
    send(
        &mut ws,
        &ClientMsg::Hello {
            display_name: Some(name.into()),
        },
    )
    .await?;
    send(
        &mut ws,
        &ClientMsg::DocSyncRequest {
            state_vector: doc.transact().state_vector().encode_v2(),
        },
    )
    .await?;
    send(
        &mut ws,
        &ClientMsg::PresenceUpdate(Presence {
            display_name: Some(name.into()),
            ..Presence::default()
        }),
    )
    .await?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let frame = tokio::time::timeout_at(deadline, ws.next())
            .await
            .map_err(|_| "no sync within 15 s")?
            .ok_or("socket ended")?
            .map_err(|e| e.to_string())?;
        let Message::Binary(bytes) = frame else {
            continue;
        };
        if let Ok(ServerMsg::DocSyncResponse { update }) = decode::<ServerMsg>(&bytes) {
            apply_v2(&doc, &update)?;
            return Ok((ws, doc));
        }
    }
}

/// The primitive whose `name` is the seed's text card: (its id, its entry).
fn text_card(doc: &Doc) -> Result<(String, Out), String> {
    let txn = doc.transact();
    let prims = txn.get_map("primitives").ok_or("no primitives")?;
    for (id, value) in prims.iter(&txn) {
        let json = value.to_json(&txn);
        if let Any::Map(m) = &json {
            if matches!(m.get("name"), Some(Any::String(n)) if n.as_ref() == TEXT_CARD) {
                return Ok((id.to_owned(), value.clone()));
            }
        }
    }
    Err(format!("no primitive named {TEXT_CARD:?}"))
}

/// The text card's words (its `data` blocks, joined).
fn text_of(doc: &Doc) -> Result<String, String> {
    let (_, value) = text_card(doc)?;
    let txn = doc.transact();
    let Any::Map(m) = value.to_json(&txn) else {
        return Err("not a record".into());
    };
    let Some(Any::String(data)) = m.get("data") else {
        return Err("no data".into());
    };
    let data: serde_json::Value = serde_json::from_str(data).map_err(|e| e.to_string())?;
    let mut out = String::new();
    for block in data["blocks"].as_array().into_iter().flatten() {
        for inline in block["inlines"].as_array().into_iter().flatten() {
            out.push_str(inline["text"].as_str().unwrap_or(""));
        }
    }
    Ok(out)
}

/// Rewrites the text card's words; returns the update (v2).
fn set_text(doc: &Doc, text: &str) -> Result<Vec<u8>, String> {
    let (id, value) = text_card(doc)?;
    let before = doc.transact().state_vector();
    {
        let mut txn = doc.transact_mut();
        let data_of = |m: &std::collections::HashMap<String, Any>| -> Result<String, String> {
            let Some(Any::String(data)) = m.get("data") else {
                return Err("no data".into());
            };
            let mut data: serde_json::Value =
                serde_json::from_str(data).map_err(|e| e.to_string())?;
            data["blocks"] = serde_json::json!([{ "type": "p", "inlines": [{ "text": text }] }]);
            Ok(data.to_string())
        };
        match value {
            // a primitive is its own map: change the one field
            Out::YMap(map) => {
                let Any::Map(m) = map.to_json(&txn) else {
                    return Err("not a record".into());
                };
                let data = data_of(&m)?;
                map.insert(&mut txn, "data", data);
            }
            // a primitive kept as a plain record: write it whole
            other => {
                let Any::Map(m) = other.to_json(&txn) else {
                    return Err("not a record".into());
                };
                let mut m: std::collections::HashMap<String, Any> = (*m).clone();
                let data = data_of(&m)?;
                m.insert("data".into(), Any::from(data));
                let prims: MapRef = txn.get_or_insert_map("primitives");
                prims.insert(&mut txn, id.as_str(), Any::from(m));
            }
        }
    }
    Ok(doc.transact().encode_state_as_update_v2(&before))
}

async fn send(ws: &mut Socket, msg: &ClientMsg) -> Result<(), String> {
    let bytes = encode(msg).map_err(|e| e.to_string())?;
    ws.send(Message::Binary(bytes.into()))
        .await
        .map_err(|e| e.to_string())
}

/// The dev sign-in's loopback flow; an HTTP client plays the browser.
async fn sign_in(server: &Url, email: &str) -> Result<SessionToken, String> {
    let options = SignInOptions {
        login_hint: Some(email.into()),
        timeout: Some(Duration::from_secs(30)),
    };
    auth::sign_in(server, options, |start| async move {
        let browser = reqwest::Client::builder()
            .no_proxy()
            .build()
            .map_err(|e| e.to_string())?;
        let res = browser.get(start).send().await.map_err(|e| e.to_string())?;
        if !res.status().is_success() {
            return Err(format!("sign-in page answered {}", res.status()));
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("sign in {email}: {e}"))
}
