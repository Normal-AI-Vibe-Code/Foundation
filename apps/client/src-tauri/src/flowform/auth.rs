//! Native sign-in through a one-shot loopback listener, ported from
//! flowform-desktop `src/main/auth/loopback-sign-in.ts`:
//!
//! 1. Listen on `127.0.0.1:<random port>`.
//! 2. Open `{server}/auth/google/start?cb=http://127.0.0.1:<port>/done/<nonce>`
//!    (the nonce is fresh per attempt).
//! 3. The server redirects the browser to `cb?session_token=<uuid>` (303).
//!    Only a GET to this attempt's exact path counts; anything else gets a
//!    404 and is ignored, so a local process that finds the port can neither
//!    inject a session nor abort the sign-in. We answer with a 302 to the
//!    server's result page carrying only `?status=ok|failed`.

use std::future::Future;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use url::Url;
use uuid::Uuid;

use super::SessionToken;

pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(120);
const START_PATH: &str = "/auth/google/start";
const RESULT_PATH: &str = "/auth/native/result";
const MAX_REQUEST_HEAD: usize = 8 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum SignInError {
    #[error("sign-in timed out")]
    TimedOut,
    #[error("could not open the browser: {0}")]
    Open(String),
    #[error("sign-in failed: {0}")]
    Failed(&'static str),
    #[error("loopback listener: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Default)]
pub struct SignInOptions {
    /// Dev sign-in only (`FLOWFORM_DEV_SIGN_IN=1`): which allow-listed account.
    pub login_hint: Option<String>,
    pub timeout: Option<Duration>,
}

/// Runs one sign-in attempt. `open` receives the start URL and opens it (the
/// system browser in the app; an HTTP client that follows redirects headless).
/// The listener is dropped on every exit path.
pub async fn sign_in<F, Fut>(
    server: &Url,
    options: SignInOptions,
    open: F,
) -> Result<SessionToken, SignInError>
where
    F: FnOnce(Url) -> Fut,
    Fut: Future<Output = Result<(), String>>,
{
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    let callback_path = format!("/done/{}", Uuid::new_v4().simple());
    let callback = format!("http://127.0.0.1:{port}{callback_path}");

    let mut start = server.join(START_PATH).expect("static path joins");
    {
        let mut q = start.query_pairs_mut();
        q.append_pair("cb", &callback);
        if let Some(hint) = &options.login_hint {
            q.append_pair("login_hint", hint);
        }
    }
    let result_base = server.join(RESULT_PATH).expect("static path joins");

    let accept = accept_callback(&listener, &callback_path, &result_base);
    let open = open(start);
    tokio::pin!(accept, open);
    let work = async {
        let mut opened = false;
        loop {
            tokio::select! {
                outcome = &mut accept => return outcome,
                res = &mut open, if !opened => {
                    opened = true;
                    res.map_err(SignInError::Open)?;
                }
            }
        }
    };
    tokio::time::timeout(options.timeout.unwrap_or(SIGN_IN_TIMEOUT), work)
        .await
        .map_err(|_| SignInError::TimedOut)?
}

async fn accept_callback(
    listener: &TcpListener,
    callback_path: &str,
    result_base: &Url,
) -> Result<SessionToken, SignInError> {
    loop {
        let (mut stream, _) = listener.accept().await?;
        let Ok(Some(target)) = read_get_target(&mut stream).await else {
            let _ = respond(&mut stream, "404 Not Found", None).await;
            continue;
        };
        let (path, query) = target.split_once('?').unwrap_or((&target, ""));
        if path != callback_path {
            let _ = respond(&mut stream, "404 Not Found", None).await;
            continue;
        }
        let token = url::form_urlencoded::parse(query.as_bytes())
            .find(|(k, _)| k == "session_token")
            .and_then(|(_, v)| SessionToken::parse(&v));
        let mut location = result_base.clone();
        location
            .query_pairs_mut()
            .append_pair("status", if token.is_some() { "ok" } else { "failed" });
        let _ = respond(&mut stream, "302 Found", Some(location.as_str())).await;
        return token.ok_or(SignInError::Failed(
            "missing or malformed session_token in redirect",
        ));
    }
}

/// The request target of a GET, or `None` for any other method.
async fn read_get_target(stream: &mut TcpStream) -> std::io::Result<Option<String>> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let read = async {
        while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = stream.read(&mut chunk).await?;
            if n == 0 || buf.len() + n > MAX_REQUEST_HEAD {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        Ok::<_, std::io::Error>(())
    };
    tokio::time::timeout(Duration::from_secs(5), read)
        .await
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))??;
    let head = String::from_utf8_lossy(&buf);
    let mut parts = head.lines().next().unwrap_or("").split(' ');
    Ok(match (parts.next(), parts.next()) {
        (Some("GET"), Some(target)) => Some(target.to_owned()),
        _ => None,
    })
}

async fn respond(
    stream: &mut TcpStream,
    status: &str,
    location: Option<&str>,
) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {status}\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n"
    );
    if let Some(location) = location {
        head.push_str(&format!("Location: {location}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    stream.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn get(url: &str) -> (u16, Option<String>) {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .unwrap();
        let res = client.get(url).send().await.unwrap();
        let loc = res
            .headers()
            .get("location")
            .map(|v| v.to_str().unwrap().to_owned());
        (res.status().as_u16(), loc)
    }

    #[tokio::test]
    async fn only_the_exact_callback_counts() {
        super::super::http::install_crypto_provider();
        let server = Url::parse("http://flowform.invalid").unwrap();
        let id = Uuid::new_v4();
        let token = sign_in(&server, SignInOptions::default(), |start| async move {
            let cb = start
                .query_pairs()
                .find(|(k, _)| k == "cb")
                .map(|(_, v)| v.into_owned())
                .unwrap();
            tokio::spawn(async move {
                let base = Url::parse(&cb).unwrap();
                // wrong path and a tampered nonce are ignored
                assert_eq!(get(base.join("/done/other").unwrap().as_str()).await.0, 404);
                assert_eq!(get(&format!("{cb}x?session_token={id}")).await.0, 404);
                let (status, loc) = get(&format!("{cb}?session_token={}", id.simple())).await;
                assert_eq!(status, 302);
                assert_eq!(
                    loc.as_deref(),
                    Some("http://flowform.invalid/auth/native/result?status=ok")
                );
            });
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(token, SessionToken::from_uuid(id));
    }

    #[tokio::test]
    async fn a_malformed_token_fails_and_a_silent_browser_times_out() {
        super::super::http::install_crypto_provider();
        let server = Url::parse("http://flowform.invalid").unwrap();
        let err = sign_in(&server, SignInOptions::default(), |start| async move {
            let cb = start
                .query_pairs()
                .find(|(k, _)| k == "cb")
                .map(|(_, v)| v.into_owned())
                .unwrap();
            tokio::spawn(async move {
                let (_, loc) = get(&format!("{cb}?session_token=nope")).await;
                assert!(loc.unwrap().ends_with("status=failed"));
            });
            Ok(())
        })
        .await
        .unwrap_err();
        assert!(matches!(err, SignInError::Failed(_)));

        let options = SignInOptions {
            timeout: Some(Duration::from_millis(50)),
            ..Default::default()
        };
        let err = sign_in(&server, options, |_| async { Ok(()) })
            .await
            .unwrap_err();
        assert!(matches!(err, SignInError::TimedOut));
    }
}
