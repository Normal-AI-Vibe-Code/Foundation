//! The flowform-server REST client. Every request carries
//! `x-flowform-client-version`; refusals are classified the way
//! flowform-desktop `src/main/server/client.ts` does:
//! 426 → update required (`x-flowform-min-client-version`), 503 with
//! `x-flowform-maintenance: 1` → maintenance, 401 → session rejected,
//! 403/404 → room unavailable.

use flowform_protocol::maintenance::{MAINTENANCE_HEADER, MAINTENANCE_REFUSED};
use flowform_protocol::{CLIENT_VERSION_HEADER, MIN_CLIENT_VERSION_HEADER};
use reqwest::header::{HeaderMap, HeaderValue};
use reqwest::StatusCode;
use serde::Deserialize;
use url::Url;

use super::{SessionToken, CLIENT_VERSION};

/// reqwest is built without a crypto provider (like tauri-plugin-updater);
/// install ring once before building a client.
pub fn install_crypto_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

/// A refusal any request or upgrade can get.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Gate {
    #[error("this client is too old (minimum {min:?})")]
    UpdateRequired { min: Option<String> },
    #[error("the server is in maintenance")]
    Maintenance,
    #[error("the session was rejected")]
    SessionRejected,
    #[error("the room is unavailable ({0})")]
    RoomUnavailable(u16),
}

/// Classifies a refusal from its status and headers; `None` for anything else.
pub fn classify(status: u16, headers: &http_headers::Map) -> Option<Gate> {
    match status {
        426 => Some(Gate::UpdateRequired {
            min: headers.get(MIN_CLIENT_VERSION_HEADER),
        }),
        503 if headers.get(MAINTENANCE_HEADER).as_deref() == Some(MAINTENANCE_REFUSED) => {
            Some(Gate::Maintenance)
        }
        401 => Some(Gate::SessionRejected),
        403 | 404 => Some(Gate::RoomUnavailable(status)),
        _ => None,
    }
}

/// A header lookup shared by reqwest and tungstenite responses (they use
/// different `http` crate versions).
pub mod http_headers {
    pub struct Map(Vec<(String, String)>);

    impl Map {
        pub fn new(pairs: impl IntoIterator<Item = (String, String)>) -> Self {
            Self(pairs.into_iter().collect())
        }

        pub fn get(&self, name: &str) -> Option<String> {
            self.0
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.clone())
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum HttpError {
    #[error(transparent)]
    Gate(#[from] Gate),
    #[error("HTTP {0}")]
    Status(u16),
    #[error(transparent)]
    Transport(#[from] reqwest::Error),
}

/// `GET /auth/me` (flowform-server `auth/profile.rs` `MeResp`). Unknown fields are ignored.
#[derive(Debug, Clone, Deserialize, serde::Serialize, PartialEq, Eq)]
pub struct Me {
    pub user_id: String,
    pub display_name: String,
    pub email: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    /// "admin" | "user" | "viewer"
    pub role: String,
}

/// One entry of `GET /rooms` (flowform-server `rooms.rs` `RoomResp`).
#[derive(Debug, Clone, Deserialize, serde::Serialize, PartialEq, Eq)]
pub struct RoomSummary {
    pub room_id: String,
    pub name: String,
    /// This account's role in the room: "owner" | "editor" | "viewer" (or a newer one).
    pub role: String,
    #[serde(default)]
    pub asset_count: u64,
}

/// `GET /media/url` and `GET /rooms/:room/assets/:file/url`: a presigned address the webview
/// may load directly (it carries no session; it expires).
#[derive(Debug, Clone, Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct PresignedUrl {
    pub url: String,
    pub expires_in_secs: u64,
}

#[derive(Clone)]
pub struct FlowformHttp {
    base: Url,
    client: reqwest::Client,
}

impl FlowformHttp {
    pub fn new(base: Url) -> Result<Self, reqwest::Error> {
        install_crypto_provider();
        let mut headers = HeaderMap::new();
        headers.insert(
            CLIENT_VERSION_HEADER,
            HeaderValue::from_static(CLIENT_VERSION),
        );
        let client = reqwest::Client::builder()
            .default_headers(headers)
            .user_agent(concat!("foundation-desktop/", env!("CARGO_PKG_VERSION")))
            .build()?;
        Ok(Self { base, client })
    }

    pub fn base(&self) -> &Url {
        &self.base
    }

    /// `ws(s)://…/ws/:room`.
    pub fn room_socket_url(&self, room: &str) -> Url {
        let mut url = self
            .base
            .join(&format!("/ws/{room}"))
            .expect("valid room joins");
        let scheme = if self.base.scheme() == "https" {
            "wss"
        } else {
            "ws"
        };
        url.set_scheme(scheme).expect("ws scheme");
        url
    }

    /// Sends a request with the bearer (if any) and turns refusals into [`Gate`]s.
    async fn send(
        &self,
        method: reqwest::Method,
        path: &str,
        token: Option<&SessionToken>,
    ) -> Result<reqwest::Response, HttpError> {
        let url = self.base.join(path).map_err(|_| HttpError::Status(400))?;
        let mut req = self.client.request(method, url);
        if let Some(token) = token {
            req = req.header(reqwest::header::AUTHORIZATION, token.bearer());
        }
        // without_url: a transport error names no address (none carries a secret, but logs stay plain)
        let res = req.send().await.map_err(|e| e.without_url())?;
        let status = res.status();
        if status.is_success() {
            return Ok(res);
        }
        let headers = http_headers::Map::new(
            res.headers()
                .iter()
                .map(|(k, v)| (k.as_str().to_owned(), v.to_str().unwrap_or("").to_owned())),
        );
        Err(match classify(status.as_u16(), &headers) {
            Some(gate) => gate.into(),
            None => HttpError::Status(status.as_u16()),
        })
    }

    pub async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        token: Option<&SessionToken>,
    ) -> Result<T, HttpError> {
        let res = self.send(reqwest::Method::GET, path, token).await?;
        if res.status() != StatusCode::OK {
            return Err(HttpError::Status(res.status().as_u16()));
        }
        Ok(res.json().await.map_err(|e| e.without_url())?)
    }

    /// Any method with an optional JSON body: the status, headers and raw body, whatever the
    /// status (the caller classifies refusals). Messaging (`chat.rs`) words its own 4xx answers.
    pub async fn request_raw(
        &self,
        method: reqwest::Method,
        path_and_query: &str,
        body: Option<&serde_json::Value>,
        token: &SessionToken,
    ) -> Result<(u16, http_headers::Map, Vec<u8>), HttpError> {
        let url = self
            .base
            .join(path_and_query)
            .map_err(|_| HttpError::Status(400))?;
        // the join must stay on this server (a path like `//host` would leave it)
        if url.origin() != self.base.origin() {
            return Err(HttpError::Status(400));
        }
        let mut req = self
            .client
            .request(method, url)
            .header(reqwest::header::AUTHORIZATION, token.bearer());
        if let Some(body) = body {
            req = req.json(body);
        }
        let res = req.send().await.map_err(|e| e.without_url())?;
        let status = res.status().as_u16();
        let headers = http_headers::Map::new(
            res.headers()
                .iter()
                .map(|(k, v)| (k.as_str().to_owned(), v.to_str().unwrap_or("").to_owned())),
        );
        let bytes = res.bytes().await.map_err(|e| e.without_url())?.to_vec();
        Ok((status, headers, bytes))
    }

    /// A POST with no body whose answer has none either (`/auth/logout`: 204).
    pub async fn post_empty(&self, path: &str, token: &SessionToken) -> Result<u16, HttpError> {
        let res = self.send(reqwest::Method::POST, path, Some(token)).await?;
        Ok(res.status().as_u16())
    }

    /// `GET /auth/me`.
    pub async fn me(&self, token: &SessionToken) -> Result<Me, HttpError> {
        self.get_json("/auth/me", Some(token)).await
    }

    /// `GET /rooms`: the rooms this account belongs to (the same list as the MCP `list_rooms` tool).
    pub async fn rooms(&self, token: &SessionToken) -> Result<Vec<RoomSummary>, HttpError> {
        self.get_json("/rooms", Some(token)).await
    }

    /// `POST /auth/logout`: the server forgets the session (by its hash). 204 either way.
    pub async fn logout(&self, token: &SessionToken) -> Result<(), HttpError> {
        self.post_empty("/auth/logout", token).await.map(|_| ())
    }

    /// `GET /media/url?key=`: a `flowform-media:<key>` source, presigned.
    pub async fn media_url(
        &self,
        key: &str,
        token: &SessionToken,
    ) -> Result<PresignedUrl, HttpError> {
        let mut path = Url::parse("http://x/media/url").expect("static url");
        path.query_pairs_mut().append_pair("key", key);
        self.get_json(
            &format!("{}?{}", path.path(), path.query().unwrap_or("")),
            Some(token),
        )
        .await
    }

    /// `GET /rooms/:room/assets/:file/url?role=`: a file panel's file, presigned. The caller
    /// checks `room` and `file_id` are plain ids.
    pub async fn asset_url(
        &self,
        room: &str,
        file_id: &str,
        role: &str,
        token: &SessionToken,
    ) -> Result<PresignedUrl, HttpError> {
        let mut path = Url::parse("http://x/").expect("static url");
        path.path_segments_mut()
            .expect("base")
            .extend(["rooms", room, "assets", file_id, "url"]);
        path.query_pairs_mut().append_pair("role", role);
        self.get_json(
            &format!("{}?{}", path.path(), path.query().unwrap_or("")),
            Some(token),
        )
        .await
    }

    /// Public `GET /maintenance`.
    pub async fn maintenance_active(&self) -> Result<bool, HttpError> {
        let notice: flowform_protocol::maintenance::MaintenanceNotice = self
            .get_json(
                flowform_protocol::maintenance::MAINTENANCE_STATUS_PATH,
                None,
            )
            .await?;
        Ok(notice.maintenance)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&str, &str)]) -> http_headers::Map {
        http_headers::Map::new(pairs.iter().map(|(k, v)| ((*k).into(), (*v).into())))
    }

    #[test]
    fn gates() {
        assert_eq!(
            classify(426, &headers(&[("X-Flowform-Min-Client-Version", "2.0.0")])),
            Some(Gate::UpdateRequired {
                min: Some("2.0.0".into())
            })
        );
        assert_eq!(
            classify(503, &headers(&[("x-flowform-maintenance", "1")])),
            Some(Gate::Maintenance)
        );
        assert_eq!(classify(503, &headers(&[])), None);
        assert_eq!(classify(401, &headers(&[])), Some(Gate::SessionRejected));
        assert_eq!(
            classify(404, &headers(&[])),
            Some(Gate::RoomUnavailable(404))
        );
        assert_eq!(classify(500, &headers(&[])), None);
    }

    #[test]
    fn socket_url() {
        let http = FlowformHttp::new(Url::parse("https://example.test").unwrap()).unwrap();
        assert_eq!(
            http.room_socket_url("dev-every-kind").as_str(),
            "wss://example.test/ws/dev-every-kind"
        );
        let http = FlowformHttp::new(Url::parse("http://127.0.0.1:9").unwrap()).unwrap();
        assert_eq!(http.room_socket_url("r").as_str(), "ws://127.0.0.1:9/ws/r");
    }
}
