//! The messages diagnostic log: one line per messaging call (method, route with ids taken
//! out, status, the answer's shape, time taken) and the adapter's own counts, in
//! `chat.log` under the app's log folder (`~/Library/Logs/<bundle id>/` on macOS). It says
//! what a server answered without what anyone wrote: no message text, no names, no ids, no
//! tokens. Kept small (rolled over at 1 MB, one old file kept).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use serde_json::Value;

const ROLL_AT: u64 = 1024 * 1024;
const LINE_MAX: usize = 600;

/// The route with its ids taken out: `/me/conversations/:id/messages/:id?limit` (query keys
/// kept, their values only for `kind`, `limit`, `before`, `after`, which are not content).
pub fn route(path_and_query: &str) -> String {
    let (path, query) = path_and_query
        .split_once('?')
        .map_or((path_and_query, None), |(p, q)| (p, Some(q)));
    let mut out: String = path
        .split('/')
        .map(|seg| if looks_like_id(seg) { ":id" } else { seg })
        .collect::<Vec<_>>()
        .join("/");
    if let Some(q) = query {
        let kept: Vec<String> = q
            .split('&')
            .map(|kv| match kv.split_once('=') {
                Some((k, v)) if matches!(k, "kind" | "limit" | "before" | "after") => {
                    format!("{k}={}", v.chars().take(16).collect::<String>())
                }
                Some((k, _)) => format!("{k}=…"),
                None => kv.to_string(),
            })
            .collect();
        out.push('?');
        out.push_str(&kept.join("&"));
    }
    out
}

fn looks_like_id(seg: &str) -> bool {
    seg.len() >= 12 && seg.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// What came back, as counts and field names: `array(8) kinds{channel:2,direct:5,group_dm:1}`,
/// `object{messages:50,next_before}`, `null`. Never a value that someone wrote.
pub fn shape(body: &Value) -> String {
    match body {
        Value::Null => "null".into(),
        Value::Array(items) => {
            let mut s = format!("array({})", items.len());
            let mut kinds: std::collections::BTreeMap<String, usize> = Default::default();
            for it in items {
                if let Some(k) = it.get("kind") {
                    let k = k.as_str().map_or_else(|| format!("{k}"), str::to_string);
                    *kinds.entry(k.chars().take(24).collect()).or_default() += 1;
                } else if it.get("conversation_id").is_some() {
                    *kinds.entry("(no kind)".into()).or_default() += 1;
                }
            }
            if !kinds.is_empty() {
                let parts: Vec<String> = kinds.iter().map(|(k, n)| format!("{k}:{n}")).collect();
                s.push_str(&format!(" kinds{{{}}}", parts.join(",")));
            }
            if let Some(Value::Object(first)) = items.first() {
                let keys: Vec<&str> = first.keys().map(String::as_str).collect();
                s.push_str(&format!(" fields[{}]", keys.join(",")));
            }
            s
        }
        Value::Object(map) => {
            let parts: Vec<String> = map
                .iter()
                .map(|(k, v)| match v {
                    Value::Array(a) => format!("{k}:{}", a.len()),
                    // the server's refusal words are not anyone's message: kept, short
                    Value::String(e) if k == "error" => {
                        format!("error:{:?}", e.chars().take(160).collect::<String>())
                    }
                    _ => k.clone(),
                })
                .collect();
            format!("object{{{}}}", parts.join(","))
        }
        Value::String(_) => "string".into(),
        other => format!("{other}").chars().take(16).collect(),
    }
}

/// Appends one line (made one line, at most 600 characters) with the time.
pub fn append(dir: &Path, line: &str) {
    let _ = fs::create_dir_all(dir);
    let file = dir.join("chat.log");
    if fs::metadata(&file)
        .map(|m| m.len() > ROLL_AT)
        .unwrap_or(false)
    {
        let _ = fs::rename(&file, dir.join("chat.log.1"));
    }
    let clean: String = line
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(LINE_MAX)
        .collect();
    let now = chrono_like_now();
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(f, "{now} {clean}");
    }
}

/// Seconds since the epoch, UTC (no date library for one log field).
fn chrono_like_now() -> String {
    let d = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}.{:03}", d.as_secs(), d.subsec_millis())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn routes_lose_their_ids_and_query_values() {
        assert_eq!(
            route("/me/conversations/fa136ba86dac4378a128ac6c497389d2/messages/52214607-2f88-4a17-9236-eb1d3e37a1dd/thread?limit=100"),
            "/me/conversations/:id/messages/:id/thread?limit=100"
        );
        assert_eq!(
            route("/me/conversations?kind=dm"),
            "/me/conversations?kind=dm"
        );
        assert_eq!(
            route("/me/conversations/x/members?limit=100&after=01a23e71aecc7d638721f8e470446d35"),
            "/me/conversations/x/members?limit=100&after=01a23e71aecc7d63"
        );
        assert_eq!(route("/me/x?q=secret"), "/me/x?q=…");
    }

    #[test]
    fn shapes_say_counts_and_fields_never_values() {
        let list = json!([
            {"conversation_id": "a", "kind": "direct", "name": "Private name"},
            {"conversation_id": "b", "kind": "channel"},
            {"conversation_id": "c"}
        ]);
        let s = shape(&list);
        assert!(
            s.starts_with("array(3) kinds{(no kind):1,channel:1,direct:1}"),
            "{s}"
        );
        assert!(!s.contains("Private name"));
        let page = json!({"messages": [{"body": "hello secret"}], "next_before": 3});
        let s = shape(&page);
        assert_eq!(s, "object{messages:1,next_before}");
        assert_eq!(
            shape(&json!({"error": "kind must be direct, dm, channel, or all"})),
            "object{error:\"kind must be direct, dm, channel, or all\"}"
        );
        assert_eq!(shape(&Value::Null), "null");
    }

    #[test]
    fn lines_are_one_line_and_roll_over() {
        let dir = std::env::temp_dir().join(format!("chatlog-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        append(&dir, "a\nb");
        let text = fs::read_to_string(dir.join("chat.log")).unwrap();
        assert_eq!(text.lines().count(), 1);
        assert!(text.trim_end().ends_with("a b"));
        fs::write(dir.join("chat.log"), vec![b'x'; (ROLL_AT + 1) as usize]).unwrap();
        append(&dir, "next");
        assert!(dir.join("chat.log.1").exists());
        assert!(fs::read_to_string(dir.join("chat.log"))
            .unwrap()
            .contains("next"));
        let _ = fs::remove_dir_all(&dir);
    }
}
