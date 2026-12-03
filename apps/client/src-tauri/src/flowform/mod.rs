//! The flowform-server transport (M0-D spike).
//!
//! flowform-server sends no CORS headers, so the webview never talks to it:
//! every HTTP request and the room WebSocket go from here.
//!
//! - [`auth`]: native sign-in through a one-shot loopback listener.
//! - [`http`]: the REST client (client-version header, 426/503 gates).
//! - [`room`]: one room socket: handshake, live updates, ping, reconnect.
//! - [`backoff`]: reconnect pacing.
//! - [`commands`]: Tauri commands that stream a room to the webview.
//!
//! Wire facts this module relies on (flowform-server `server.rs`):
//! frames are bincode-2 `flowform_protocol::{ClientMsg, ServerMsg}`; the first
//! client frame must arrive within 10 s (any `ClientMsg`, we send `Hello`);
//! Yjs payloads are **update encoding v2** (`diff_v2` / `apply_update_v2`),
//! state vectors too.

pub mod auth;
pub mod backoff;
pub mod commands;
pub mod http;
pub mod room;
pub mod summary;

use std::fmt;
use uuid::Uuid;

/// This client's release version, sent as `x-flowform-client-version`.
pub const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");

/// A 30-day bearer for flowform-server. Its `Debug` never prints the value.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct SessionToken(Uuid);

impl SessionToken {
    pub fn parse(raw: &str) -> Option<Self> {
        Uuid::parse_str(raw.trim()).ok().map(Self)
    }

    pub fn from_uuid(id: Uuid) -> Self {
        Self(id)
    }

    /// The `Authorization` header value.
    pub fn bearer(&self) -> String {
        format!("Bearer {}", self.0.simple())
    }
}

impl fmt::Debug for SessionToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SessionToken(<redacted>)")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_parses_both_forms_and_never_prints() {
        let id = Uuid::new_v4();
        let a = SessionToken::parse(&id.simple().to_string()).unwrap();
        let b = SessionToken::parse(&id.hyphenated().to_string()).unwrap();
        assert_eq!(a, b);
        assert!(!format!("{a:?}").contains(&id.simple().to_string()));
        assert_eq!(a.bearer(), format!("Bearer {}", id.simple()));
        assert!(SessionToken::parse("not-a-token").is_none());
    }
}
