//! The app's only backend: flowform-server.
//!
//! flowform-server sends no CORS headers, so the webview never talks to it:
//! every HTTP request and the room WebSocket go from here, and the session
//! token stays here (in the OS keychain between launches).
//!
//! - [`auth`]: native sign-in through a one-shot loopback listener.
//! - [`keychain`]: the session token per server, in the OS keychain.
//! - [`http`]: the REST client (client-version header, 426/503 gates).
//! - [`service`]: the signed-in shell: sign-in, session restore, `/auth/me`,
//!   `GET /rooms`, sign-out, rooms; shared by the Tauri commands and the e2e harness.
//! - [`room`]: one room socket: handshake, live updates, ping, reconnect.
//! - [`chat`]: messages (ChatForm): the allow-listed `/me/*` messaging calls and `/ws/me`.
//! - [`backoff`]: reconnect pacing.
//! - [`commands`]: the Tauri commands (thin wrappers over [`service`]).
//!
//! Wire facts this module relies on (flowform-server `server.rs`):
//! frames are bincode-2 `flowform_protocol::{ClientMsg, ServerMsg}`; the first
//! client frame must arrive within 10 s (any `ClientMsg`, we send `Hello`);
//! Yjs payloads are **update encoding v2** (`diff_v2` / `apply_update_v2`),
//! state vectors too.

pub mod auth;
pub mod backoff;
pub mod chat;
pub mod chatlog;
pub mod commands;
pub mod http;
pub mod keychain;
pub mod room;
pub mod service;
pub mod summary;

use std::fmt;
use uuid::Uuid;

/// What this client tells flowform-server it is (`x-flowform-client-version`).
///
/// The server's minimum-version gate (426 / close 1008) is shared with flowform-desktop,
/// the Electron client, whose newest release is 2.1.0. This client sends the same version,
/// so any minimum the Electron client meets, this one meets too. It follows the Electron
/// line, not this app's own package version (0.3.x, which would be refused by any minimum
/// set for the Electron client).
pub const CLIENT_VERSION: &str = "2.1.0";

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

    /// The token as stored in the keychain. Never logged or sent to the webview.
    pub(crate) fn secret(&self) -> String {
        self.0.simple().to_string()
    }
}

impl fmt::Debug for SessionToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SessionToken(<redacted>)")
    }
}

/// A server address the app may sign in to: http(s), a host, no credentials; kept as its
/// origin (path, query and fragment dropped).
pub fn parse_server(raw: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(raw.trim()).map_err(|_| "not a server address".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("a server address starts with https:// or http://".into());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("not a server address".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("a server address carries no credentials".into());
    }
    url::Url::parse(&url.origin().ascii_serialization()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_addresses() {
        assert_eq!(
            parse_server("https://server.formresearch.ai/x?y#z")
                .unwrap()
                .as_str(),
            "https://server.formresearch.ai/"
        );
        assert_eq!(
            parse_server(" http://127.0.0.1:1234 ").unwrap().as_str(),
            "http://127.0.0.1:1234/"
        );
        assert!(parse_server("file:///etc/passwd").is_err());
        assert!(parse_server("javascript:alert(1)").is_err());
        assert!(parse_server("https://user:pw@example.test").is_err());
        assert!(parse_server("nope").is_err());
    }

    #[test]
    fn client_version_is_at_least_the_electron_line() {
        let parts: Vec<u32> = CLIENT_VERSION
            .split('.')
            .map(|p| p.parse().unwrap())
            .collect();
        assert_eq!(parts.len(), 3);
        // the Electron line is 2.x; a minimum set for it must admit this client
        assert!(parts[0] >= 2);
    }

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
