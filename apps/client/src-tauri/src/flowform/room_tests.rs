//! The read-only board bridge against a scripted stand-in for flowform-server's `/ws/:room`:
//! the handshake, the status codes, reconnect with backoff, and a new doc on every connection.

use super::*;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use url::Url;
use uuid::Uuid;
use yrs::{Map, WriteTxn};

/// What one connection to the fake server does.
#[derive(Clone)]
enum Script {
    /// Refuse the upgrade with this status (and headers).
    Refuse(u16, Vec<(&'static str, &'static str)>),
    /// Accept without echoing the board capability.
    NoEcho,
    /// Accept, welcome, answer the sync with `board`, send `then`, then close with `close` (or
    /// hold the socket open when `None`).
    Serve {
        board: Vec<u8>,
        then: Vec<ServerMsg>,
        close: Option<u16>,
    },
}

#[derive(Default)]
struct Seen {
    /// per connection: the upgrade's headers (lowercase names)
    headers: Vec<Vec<(String, String)>>,
    /// per connection: what the client sent
    sent: Vec<Vec<ClientMsg>>,
}

struct Fake {
    url: Url,
    seen: Arc<Mutex<Seen>>,
}

/// A board (v2) with one root map `root` holding `key: value`.
fn board(root: &str, key: &str, value: i64) -> Vec<u8> {
    let doc = Doc::new();
    {
        let mut txn = doc.transact_mut();
        txn.get_or_insert_map("meta").insert(&mut txn, "schema", 7);
        txn.get_or_insert_map(root).insert(&mut txn, key, value);
    }
    let out = doc
        .transact()
        .encode_state_as_update_v2(&StateVector::default());
    out
}

/// An update (v2) on top of `base` that sets `root.key = value`.
fn update_on(base: &[u8], root: &str, key: &str, value: i64) -> Vec<u8> {
    let doc = Doc::new();
    apply_v2(&doc, base).unwrap();
    let before = doc.transact().state_vector();
    {
        let mut txn = doc.transact_mut();
        txn.get_or_insert_map(root).insert(&mut txn, key, value);
    }
    let out = doc.transact().encode_state_as_update_v2(&before);
    out
}

fn presence(name: &str) -> Presence {
    Presence {
        cursor: None,
        selection: vec!["a".into(), "b".into()],
        display_name: Some(name.into()),
        viewed_board_id: Some("b1".into()),
        user_id: Some("u2".into()),
    }
}

async fn fake(scripts: Vec<Script>) -> Fake {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let seen = Arc::new(Mutex::new(Seen::default()));
    let record = seen.clone();
    tokio::spawn(async move {
        let mut n = 0;
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                return;
            };
            let script = scripts[n.min(scripts.len() - 1)].clone();
            n += 1;
            let record = record.clone();
            tokio::spawn(async move { serve(stream, script, record).await });
        }
    });
    Fake { url, seen }
}

async fn serve(stream: TcpStream, script: Script, seen: Arc<Mutex<Seen>>) {
    let conn = {
        let mut s = seen.lock().unwrap();
        s.headers.push(vec![]);
        s.sent.push(vec![]);
        s.headers.len() - 1
    };
    let record = seen.clone();
    let answer = script.clone();
    // tungstenite's handshake callback type, not ours to box
    #[allow(clippy::result_large_err)]
    let callback = move |req: &Request, mut res: Response| -> Result<Response, ErrorResponse> {
        record.lock().unwrap().headers[conn] = req
            .headers()
            .iter()
            .map(|(k, v)| (k.as_str().to_owned(), v.to_str().unwrap_or("").to_owned()))
            .collect();
        match &answer {
            Script::Refuse(status, headers) => {
                let mut err = ErrorResponse::new(Some("refused".into()));
                *err.status_mut() = tungstenite::http::StatusCode::from_u16(*status).unwrap();
                for (k, v) in headers {
                    err.headers_mut()
                        .insert(*k, tungstenite::http::HeaderValue::from_static(v));
                }
                Err(err)
            }
            Script::NoEcho => Ok(res),
            Script::Serve { .. } => {
                res.headers_mut().insert(
                    BOARD_CAPABILITY_HEADER,
                    tungstenite::http::HeaderValue::from_static(FOUNDATION_V6),
                );
                Ok(res)
            }
        }
    };
    let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
        return;
    };
    let record = |msg: ClientMsg| seen.lock().unwrap().sent[conn].push(msg);
    let out = |msg: ServerMsg| Message::Binary(encode(&msg).unwrap().into());
    let Script::Serve { board, then, close } = script else {
        // NoEcho: hold until the client goes
        while let Some(Ok(_)) = ws.next().await {}
        return;
    };
    // the server joins the socket to the room on the first client frame
    let mut welcomed = false;
    while let Some(Ok(frame)) = ws.next().await {
        let Message::Binary(bytes) = frame else {
            continue;
        };
        let msg: ClientMsg = decode(&bytes).unwrap();
        let first = !welcomed;
        let sync = matches!(msg, ClientMsg::DocSyncRequest { .. });
        record(msg);
        if first {
            welcomed = true;
            let welcome = ServerMsg::Welcome {
                client_id: Uuid::new_v4(),
                peers: vec![(Uuid::new_v4(), presence("Electron Ed"))],
                session_token: Uuid::new_v4(),
            };
            ws.send(out(welcome)).await.unwrap();
        }
        if sync {
            ws.send(out(ServerMsg::DocSyncResponse {
                update: board.clone(),
            }))
            .await
            .unwrap();
            for msg in then.clone() {
                ws.send(out(msg)).await.unwrap();
            }
            if let Some(code) = close {
                let _ = ws
                    .close(Some(tungstenite::protocol::CloseFrame {
                        code: code.into(),
                        reason: "restarting".into(),
                    }))
                    .await;
                // read until the client's side of the close arrives
                while let Some(Ok(_)) = ws.next().await {}
                return;
            }
        }
    }
}

fn config(fake: &Fake) -> RoomConfig {
    super::super::http::install_crypto_provider();
    RoomConfig {
        http: FlowformHttp::new(fake.url.clone()).unwrap(),
        room: "dev-every-kind".into(),
        token: SessionToken::from_uuid(Uuid::new_v4()),
        display_name: Some("Tauri Tess".into()),
    }
}

fn fast() -> ReconnectBackoff {
    ReconnectBackoff::scaled(
        Duration::from_millis(20),
        Duration::from_millis(80),
        Duration::from_secs(10),
    )
}

type Events = mpsc::UnboundedReceiver<RoomEvent>;

async fn next(rx: &mut Events) -> RoomEvent {
    tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .expect("an event within 5 s")
        .expect("the session is running")
}

/// Events until (and including) the first one `stop` accepts.
async fn until(rx: &mut Events, stop: impl Fn(&RoomEvent) -> bool) -> Vec<RoomEvent> {
    let mut out = vec![];
    loop {
        let ev = next(rx).await;
        let done = stop(&ev);
        out.push(ev);
        if done {
            return out;
        }
    }
}

fn ended(ev: &RoomEvent) -> Option<EndReason> {
    match ev {
        RoomEvent::Status(RoomStatus::Ended(r)) => Some(r.clone()),
        _ => None,
    }
}

fn map_value(doc: &Doc, root: &str, key: &str) -> Option<String> {
    let txn = doc.transact();
    let map = txn.get_map(root)?;
    map.get(&txn, key).map(|v| v.to_string(&txn))
}

fn empty_state_vector() -> Vec<u8> {
    Doc::new().transact().state_vector().encode_v2()
}

#[tokio::test]
async fn handshake_sync_live_updates_and_peers() {
    let base = board("objects", "card", 1);
    let live = update_on(&base, "objects", "card", 2);
    let peer = Uuid::new_v4();
    let fake = fake(vec![Script::Serve {
        board: base,
        then: vec![
            ServerMsg::DocUpdate {
                update: live.clone(),
            },
            ServerMsg::PeerJoined {
                client_id: peer,
                presence: presence("Electron Ed"),
            },
            ServerMsg::PeerLeft { client_id: peer },
        ],
        close: None,
    }])
    .await;
    let (handle, mut rx) = spawn_with(config(&fake), fast());

    let evs = until(&mut rx, |e| matches!(e, RoomEvent::PeerLeft { .. })).await;
    let kinds: Vec<String> = evs
        .iter()
        .map(|e| {
            format!("{e:?}")
                .split([' ', '(', '{'])
                .next()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert_eq!(
        kinds,
        [
            "Status",
            "Status",
            "Welcome",
            "Status",
            "Synced",
            "Update",
            "PeerJoined",
            "PeerLeft"
        ],
        "{evs:?}"
    );
    assert!(matches!(evs[0], RoomEvent::Status(RoomStatus::Connecting)));
    assert!(matches!(evs[1], RoomEvent::Status(RoomStatus::Syncing)));
    assert!(matches!(evs[3], RoomEvent::Status(RoomStatus::Live)));
    let RoomEvent::Welcome { peers, .. } = &evs[2] else {
        unreachable!()
    };
    assert_eq!(peers.len(), 1);
    assert_eq!(peers[0].display_name.as_deref(), Some("Electron Ed"));
    assert_eq!(peers[0].selected, 2);
    // Synced is the whole board; Update is the server's own bytes
    let RoomEvent::Synced { update } = &evs[4] else {
        unreachable!()
    };
    let check = Doc::new();
    apply_v2(&check, update).unwrap();
    assert_eq!(map_value(&check, "meta", "schema").as_deref(), Some("7"));
    assert!(matches!(&evs[5], RoomEvent::Update { update } if *update == live));
    let RoomEvent::PeerJoined(p) = &evs[6] else {
        unreachable!()
    };
    assert_eq!(p.client_id, peer.to_string());
    assert_eq!(p.user_id.as_deref(), Some("u2"));
    // the replica has the live update
    assert_eq!(
        map_value(&handle.doc(), "objects", "card").as_deref(),
        Some("2")
    );

    // presence later is sent as it changes
    handle.set_presence(Presence {
        display_name: Some("Tauri Tess, again".into()),
        ..presence("x")
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    handle.close();
    assert_eq!(
        ended(&until(&mut rx, |e| ended(e).is_some()).await.pop().unwrap()),
        Some(EndReason::Closed)
    );
    // the fake records the Bye on its own task
    tokio::time::sleep(Duration::from_millis(100)).await;

    let seen = fake.seen.lock().unwrap();
    // the upgrade: bearer, client version, foundation-v6; never a Flowform layout lease
    let headers = &seen.headers[0];
    let get = |name: &str| {
        headers
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.clone())
    };
    assert!(get("authorization").unwrap().starts_with("Bearer "));
    assert_eq!(
        get("x-flowform-client-version").as_deref(),
        Some(CLIENT_VERSION)
    );
    assert_eq!(
        get("x-flowform-board-capability").as_deref(),
        Some("foundation-v6")
    );
    assert!(get("x-flowform-room-epoch").is_none());
    assert!(get("x-flowform-frame-capability").is_none());
    assert!(!headers.iter().any(|(_, v)| v.contains("plane-v1")));

    // what the client said, in order: Hello, then (after Welcome) the sync request from an empty
    // doc and its presence; later presence; Bye. Never a DocUpdate.
    let sent = &seen.sent[0];
    assert!(matches!(sent[0], ClientMsg::Hello { display_name: None }));
    assert!(
        matches!(&sent[1], ClientMsg::DocSyncRequest { state_vector } if *state_vector == empty_state_vector())
    );
    assert!(
        matches!(&sent[2], ClientMsg::PresenceUpdate(p) if p.display_name.as_deref() == Some("Tauri Tess") && p.cursor.is_none())
    );
    assert!(
        matches!(&sent[3], ClientMsg::PresenceUpdate(p) if p.display_name.as_deref() == Some("Tauri Tess, again"))
    );
    assert!(matches!(sent.last(), Some(ClientMsg::Bye)));
    assert!(!sent
        .iter()
        .any(|m| matches!(m, ClientMsg::DocUpdate { .. })));
}

#[tokio::test]
async fn a_server_that_does_not_echo_foundation_v6_is_not_read_as_a_board() {
    let fake = fake(vec![Script::NoEcho]).await;
    let (_handle, mut rx) = spawn_with(config(&fake), fast());
    let evs = until(&mut rx, |e| ended(e).is_some()).await;
    assert_eq!(ended(evs.last().unwrap()), Some(EndReason::NotABoard));
    assert!(!evs.iter().any(|e| matches!(e, RoomEvent::Synced { .. })));
    // it never got as far as Hello
    assert!(fake.seen.lock().unwrap().sent[0].is_empty());
}

#[tokio::test]
async fn refused_upgrades_end_the_session_with_their_reason() {
    for (status, headers, want) in [
        (409, vec![], EndReason::NotMigrated),
        (403, vec![], EndReason::NotMember),
        (404, vec![], EndReason::UnknownRoom),
        (401, vec![], EndReason::Gate(Gate::SessionRejected)),
        (
            426,
            vec![("x-flowform-min-client-version", "9.0.0")],
            EndReason::Gate(Gate::UpdateRequired {
                min: Some("9.0.0".into()),
            }),
        ),
    ] {
        let fake = fake(vec![Script::Refuse(status, headers)]).await;
        let (_handle, mut rx) = spawn_with(config(&fake), fast());
        let evs = until(&mut rx, |e| ended(e).is_some()).await;
        assert_eq!(ended(evs.last().unwrap()), Some(want), "HTTP {status}");
        // an answer that won't change is not knocked on again
        assert!(
            !evs.iter()
                .any(|e| matches!(e, RoomEvent::Status(RoomStatus::Reconnecting { .. }))),
            "HTTP {status}: {evs:?}"
        );
        assert_eq!(fake.seen.lock().unwrap().headers.len(), 1);
    }
}

#[tokio::test]
async fn maintenance_parks_the_session() {
    let fake = fake(vec![Script::Refuse(
        503,
        vec![("x-flowform-maintenance", "1")],
    )])
    .await;
    let (handle, mut rx) = spawn_with(config(&fake), fast());
    until(&mut rx, |e| {
        matches!(e, RoomEvent::Status(RoomStatus::Maintenance))
    })
    .await;
    handle.close();
    let evs = until(&mut rx, |e| ended(e).is_some()).await;
    assert_eq!(ended(evs.last().unwrap()), Some(EndReason::Closed));
}

#[tokio::test]
async fn failures_back_off_and_every_reconnect_starts_from_an_empty_doc() {
    // first board: a history with `old`; the server restarts and serves a board migrated again
    // (another history, without `old`)
    let first = board("objects", "old", 1);
    let second = board("objects", "new", 2);
    let fake = fake(vec![
        Script::Serve {
            board: first,
            then: vec![],
            close: Some(1012),
        },
        Script::Refuse(500, vec![]),
        Script::Refuse(503, vec![]),
        Script::Refuse(502, vec![]),
        Script::Serve {
            board: second.clone(),
            then: vec![],
            close: None,
        },
    ])
    .await;
    let (handle, mut rx) = spawn_with(config(&fake), fast());
    let evs = until(&mut rx, |e| matches!(e, RoomEvent::Synced { .. })).await;
    assert!(evs
        .iter()
        .any(|e| matches!(e, RoomEvent::Status(RoomStatus::Live))));
    assert_eq!(
        map_value(&handle.doc(), "objects", "old").as_deref(),
        Some("1")
    );

    let evs = until(&mut rx, |e| matches!(e, RoomEvent::Synced { .. })).await;
    let delays: Vec<u128> = evs
        .iter()
        .filter_map(|e| match e {
            RoomEvent::Status(RoomStatus::Reconnecting { delay, .. }) => Some(delay.as_millis()),
            _ => None,
        })
        .collect();
    // immediate, then doubling to the cap: 0, 20, 40, 80 ms
    assert_eq!(delays, [0, 20, 40, 80], "{evs:?}");
    // the second Synced is the new board alone: the old replica was thrown away, not merged
    let RoomEvent::Synced { update } = evs.last().unwrap() else {
        unreachable!()
    };
    let fresh = Doc::new();
    apply_v2(&fresh, update).unwrap();
    assert_eq!(map_value(&fresh, "objects", "old"), None);
    assert_eq!(map_value(&fresh, "objects", "new").as_deref(), Some("2"));
    let doc = handle.doc();
    assert_eq!(map_value(&doc, "objects", "old"), None);
    assert_eq!(map_value(&doc, "objects", "new").as_deref(), Some("2"));

    handle.close();
    until(&mut rx, |e| ended(e).is_some()).await;
    let seen = fake.seen.lock().unwrap();
    assert_eq!(seen.headers.len(), 5);
    // both served connections asked from an empty state vector
    for conn in [0, 4] {
        assert!(
            seen.sent[conn].iter().any(|m| matches!(m, ClientMsg::DocSyncRequest { state_vector } if *state_vector == empty_state_vector())),
            "connection {conn}: {:?}",
            seen.sent[conn]
        );
        assert!(!seen.sent[conn]
            .iter()
            .any(|m| matches!(m, ClientMsg::DocUpdate { .. })));
    }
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
    assert_eq!(closed(frame(4503)), Stop::Maintenance);
    assert!(matches!(
        closed(frame(1008)),
        Stop::End(EndReason::Gate(Gate::UpdateRequired { .. }))
    ));
    assert!(matches!(closed(frame(1012)), Stop::Retry(_)));
    assert!(matches!(closed(None), Stop::Retry(_)));
}

#[test]
fn the_capability_echo_may_list_several_formats() {
    assert!(declares_v6("foundation-v6"));
    assert!(declares_v6("plane-v1, Foundation-V6"));
    assert!(!declares_v6("plane-v1"));
    assert!(!declares_v6("foundation-v66"));
}

#[test]
fn v2_round_trip_and_bad_bytes() {
    let update = board("m", "k", 1);
    let b = Doc::new();
    apply_v2(&b, &update).unwrap();
    assert_eq!(map_value(&b, "m", "k").as_deref(), Some("1"));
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
