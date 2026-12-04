//! Headless check of the flowform-server transport (M0-D spike). No GUI.
//!
//!   FLOWFORM_SERVER=http://127.0.0.1:<port> cargo run --example flowform_headless -- [--dump <dir>]
//!
//! Against a dev server (`FLOWFORM_DEV_SIGN_IN=1`, `seed-dev`):
//! 1. signs in as the viewer and as the editor through the real loopback flow
//!    (an HTTP client stands in for the browser and follows the redirects);
//! 2. the viewer opens the room and applies `DocSyncResponse` to a yrs Doc and
//!    prints the root keys with counts (never content);
//! 3. the editor writes a throwaway key into a scratch root and the viewer
//!    receives it as a live `DocUpdate`;
//! 4. the viewer sends a `DocUpdate` of its own: the editor never receives it
//!    and a fresh sync does not contain it (the server dropped it).
//!
//! `--watch <secs>` only follows the viewer's session (statuses, reconnects).
//!
//! `--dump <dir>` writes the sync update (`sync.v2.bin`) and the yrs summary
//! (`summary.json`) for the yjs interop check (`apps/client/scripts/flowform-yjs-check.mjs`).

use std::time::Duration;

use tauri_app_lib::flowform::auth::{self, SignInOptions};
use tauri_app_lib::flowform::http::FlowformHttp;
use tauri_app_lib::flowform::room::{self, Access, RoomConfig, RoomEvent, RoomHandle, RoomStatus};
use tauri_app_lib::flowform::{summary, SessionToken, CLIENT_VERSION};
use tokio::sync::mpsc::UnboundedReceiver;
use url::Url;
use yrs::{Doc, Map, Transact, WriteTxn};

const SCRATCH_ROOT: &str = "m0d_scratch";
const WAIT: Duration = Duration::from_secs(15);

type Events = UnboundedReceiver<RoomEvent>;

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("FAILED: {e}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    let server = std::env::var("FLOWFORM_SERVER").map_err(|_| "set FLOWFORM_SERVER")?;
    let server = Url::parse(&server).map_err(|e| e.to_string())?;
    let room_id = std::env::var("FLOWFORM_ROOM").unwrap_or_else(|_| "dev-every-kind".into());
    let args: Vec<String> = std::env::args().collect();
    let dump = args
        .iter()
        .position(|a| a == "--dump")
        .and_then(|i| args.get(i + 1))
        .map(std::path::PathBuf::from);
    let http = FlowformHttp::new(server.clone()).map_err(|e| e.to_string())?;
    println!("client version {CLIENT_VERSION}, room {room_id}");
    if let Some(secs) = args
        .iter()
        .position(|a| a == "--watch")
        .and_then(|i| args.get(i + 1))
    {
        let secs: u64 = secs.parse().map_err(|_| "--watch takes seconds")?;
        return watch(&server, &http, &room_id, Duration::from_secs(secs)).await;
    }

    let viewer = sign_in(&server, "viewer@flowform.test").await?;
    let editor = sign_in(&server, "editor@flowform.test").await?;
    println!("signed in: viewer, editor (tokens not shown)");

    let epoch = http
        .layout_epoch(&room_id, &viewer)
        .await
        .map_err(|e| e.to_string())?;
    println!(
        "layout epoch {} (writes_held={})",
        epoch.epoch, epoch.writes_held
    );

    // --- viewer: handshake and initial sync ---------------------------------
    let (v, mut v_ev) = open(&http, &room_id, viewer, Access::ReadOnly);
    let sync = wait_synced(&mut v_ev, "viewer").await?;
    let roots = summary::roots(v.doc());
    let (clients, widest) = summary::client_ids_v2(&sync).map_err(|e| e.to_string())?;
    println!(
        "viewer synced: {} bytes (v2), {} roots",
        sync.len(),
        roots.len()
    );
    for r in &roots {
        println!(
            "  root {:<24} {:<9} entries={:<5} length={}",
            r.name, r.kind, r.entries, r.length
        );
    }
    println!(
        "  clients in state: {clients}, widest client id {widest} ({} bits; fits u32: {})",
        64 - widest.leading_zeros(),
        widest <= u64::from(u32::MAX)
    );
    if let Some(dir) = &dump {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        std::fs::write(dir.join("sync.v2.bin"), &sync).map_err(|e| e.to_string())?;
        let json = serde_json::to_string_pretty(&roots).map_err(|e| e.to_string())?;
        std::fs::write(dir.join("summary.json"), json).map_err(|e| e.to_string())?;
        println!("  dumped sync update and summary to {}", dir.display());
    }

    // --- editor: a live update reaches the viewer ---------------------------
    let (e, mut e_ev) = open(&http, &room_id, editor, Access::ReadWrite);
    wait_synced(&mut e_ev, "editor").await?;
    let probe = format!("probe-{}", uuid::Uuid::new_v4().simple());
    e.edit(|txn| {
        txn.get_or_insert_map(SCRATCH_ROOT)
            .insert(txn, probe.as_str(), 1);
    });
    let update = wait_for(&mut v_ev, "viewer", |ev| match ev {
        RoomEvent::Update { update } => Some(update.len()),
        _ => None,
    })
    .await?;
    let landed = summary::root_map_has(v.doc(), SCRATCH_ROOT, &probe);
    println!("viewer received a live DocUpdate from the editor: {update} bytes; scratch key present: {landed}");
    if !landed {
        return Err("the editor's key did not reach the viewer".into());
    }

    // --- viewer: the server drops its DocUpdate -----------------------------
    let forged = format!("viewer-{}", uuid::Uuid::new_v4().simple());
    let viewer_update = {
        let doc = Doc::new();
        let mut txn = doc.transact_mut();
        txn.get_or_insert_map(SCRATCH_ROOT)
            .insert(&mut txn, forged.as_str(), 1);
        txn.encode_update_v2()
    };
    v.send_raw_update(viewer_update);
    let echoed = wait_for_quiet(&mut e_ev, Duration::from_secs(3)).await;
    let viewer_still_open = still_open(&mut v_ev);
    // a fresh connection's sync is the server's document
    let (check, mut c_ev) = open(&http, &room_id, editor, Access::ReadOnly);
    wait_synced(&mut c_ev, "fresh").await?;
    let stored = summary::root_map_has(check.doc(), SCRATCH_ROOT, &forged);
    let probe_stored = summary::root_map_has(check.doc(), SCRATCH_ROOT, &probe);
    println!(
        "viewer DocUpdate: editor received {echoed} update(s) in 3 s; in a fresh sync: {stored}; viewer socket still open: {viewer_still_open}"
    );
    println!("editor's probe in a fresh sync: {probe_stored}");
    if echoed > 0 || stored || !probe_stored {
        return Err("the server did not drop the viewer's update".into());
    }

    for h in [&v, &e, &check] {
        h.close();
    }
    for (rx, who) in [
        (&mut v_ev, "viewer"),
        (&mut e_ev, "editor"),
        (&mut c_ev, "fresh"),
    ] {
        wait_for(rx, who, |ev| {
            matches!(ev, RoomEvent::Status(RoomStatus::Ended(_))).then_some(())
        })
        .await?;
    }
    println!("OK");
    Ok(())
}

/// `--watch <secs>`: the viewer's statuses and update sizes, to see reconnects
/// (stop and start the server meanwhile).
async fn watch(
    server: &Url,
    http: &FlowformHttp,
    room: &str,
    secs: Duration,
) -> Result<(), String> {
    let viewer = sign_in(server, "viewer@flowform.test").await?;
    let (v, mut rx) = open(http, room, viewer, Access::ReadOnly);
    let start = tokio::time::Instant::now();
    while let Ok(Some(ev)) = tokio::time::timeout_at(start + secs, rx.recv()).await {
        let t = start.elapsed().as_secs_f32();
        match ev {
            RoomEvent::Status(s) => println!("{t:6.1}s status {s:?}"),
            RoomEvent::Synced { update } => println!(
                "{t:6.1}s synced {} bytes; {}",
                update.len(),
                summary::describe(&summary::roots(v.doc()))
            ),
            RoomEvent::Update { update } => println!("{t:6.1}s update {} bytes", update.len()),
            other => println!(
                "{t:6.1}s {}",
                format!("{other:?}").split([' ', '{']).next().unwrap_or("")
            ),
        }
    }
    v.close();
    Ok(())
}

/// The real loopback flow; an HTTP client plays the browser.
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
        // the last hop is the server's result page
        if !res.status().is_success() {
            return Err(format!("sign-in page answered {}", res.status()));
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("sign in {email}: {e}"))
}

fn open(
    http: &FlowformHttp,
    room: &str,
    token: SessionToken,
    access: Access,
) -> (RoomHandle, Events) {
    room::spawn(RoomConfig {
        http: http.clone(),
        room: room.into(),
        token,
        access,
    })
}

async fn wait_synced(rx: &mut Events, who: &str) -> Result<Vec<u8>, String> {
    let mut welcomed = false;
    wait_for(rx, who, |ev| match ev {
        RoomEvent::Welcome { peers, lease, .. } => {
            println!("{who}: Welcome ({peers} peers, lease {lease:?})");
            welcomed = true;
            None
        }
        RoomEvent::Synced { update } if welcomed => Some(update.clone()),
        _ => None,
    })
    .await
}

async fn wait_for<T>(
    rx: &mut Events,
    who: &str,
    mut f: impl FnMut(&RoomEvent) -> Option<T>,
) -> Result<T, String> {
    let deadline = tokio::time::Instant::now() + WAIT;
    loop {
        let ev = tokio::time::timeout_at(deadline, rx.recv())
            .await
            .map_err(|_| format!("{who}: timed out"))?
            .ok_or(format!("{who}: session ended"))?;
        if let RoomEvent::Status(s @ (RoomStatus::Reconnecting { .. } | RoomStatus::Ended(_))) = &ev
        {
            println!("{who}: {s:?}");
        }
        if let Some(t) = f(&ev) {
            return Ok(t);
        }
    }
}

/// How many document updates arrive within `window`.
async fn wait_for_quiet(rx: &mut Events, window: Duration) -> usize {
    let deadline = tokio::time::Instant::now() + window;
    let mut n = 0;
    while let Ok(Some(ev)) = tokio::time::timeout_at(deadline, rx.recv()).await {
        if matches!(ev, RoomEvent::Update { .. }) {
            n += 1;
        }
    }
    n
}

/// No status change (reconnect or end) is waiting on the channel.
fn still_open(rx: &mut Events) -> bool {
    while let Ok(ev) = rx.try_recv() {
        if matches!(ev, RoomEvent::Status(_)) {
            return false;
        }
    }
    true
}
