//! Dev-only HTTP bridge.
//!
//! The Tauri window cannot be built on a machine without WebKitGTK, so this tiny
//! server exposes the very same `finder_core` functions over HTTP/1.1. Vite
//! proxies `/api/*` to it and the React frontend runs unmodified in a browser,
//! talking to the real filesystem. No extra dependencies: std only plus serde_json.
//!
//! Run: `cargo run --bin finder-devserver` (default 127.0.0.1:5184).

use finder_core::actions;
use finder_core::archive;
use finder_core::rename;
use finder_core::listing;
use finder_core::model::mime_for;
use finder_core::preview;
use finder_core::store;
use finder_core::transfer;
use finder_core::trashbin;
use finder_core::volumes;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};

const MAX_BODY: usize = 1 << 20;

fn main() {
    let port: u16 = std::env::args()
        .nth(1)
        .and_then(|p| p.parse().ok())
        .unwrap_or(5184);
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("port in use");
    println!("finder dev server on http://127.0.0.1:{}", port);
    for stream in listener.incoming().flatten() {
        std::thread::spawn(|| {
            let _ = handle(stream);
        });
    }
}

struct Request {
    method: String,
    path: String,
    query: Vec<(String, String)>,
    body: Vec<u8>,
    headers: Vec<(String, String)>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

impl Request {
    fn arg(&self, key: &str) -> Option<String> {
        self.query
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
    }
    fn json_body(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    fn str_body(&self, key: &str) -> String {
        self.json_body()
            .get(key)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_default()
    }
    fn paths_body(&self) -> Vec<String> {
        self.json_body()
            .get("paths")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// Only pages served from this machine may talk to the bridge. Without this
/// check any website the user visits could POST `/api/delete` and wipe files.
fn origin_allowed(origin: &str) -> bool {
    let Some((_, rest)) = origin.split_once("://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or("");
    let host = authority
        .rsplit_once(':')
        .map(|(h, _)| h)
        .unwrap_or(authority);
    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

/// A response body: either held in memory, or a slice of a file that is streamed
/// so a 4 GB video never has to be loaded to preview it.
enum Body {
    Bytes(Vec<u8>),
    File { path: std::path::PathBuf, start: u64, len: u64 },
}

struct Reply {
    status: u16,
    ctype: &'static str,
    body: Body,
    extra: Vec<(&'static str, String)>,
}

fn reply(status: u16, ctype: &'static str, payload: Vec<u8>) -> Reply {
    Reply { status, ctype, body: Body::Bytes(payload), extra: Vec::new() }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        403 => "Forbidden",
        404 => "Not Found",
        416 => "Range Not Satisfiable",
        _ => "Error",
    }
}

fn handle(mut stream: TcpStream) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let target = parts.next().unwrap_or("/").to_string();
    let mut length = 0usize;
    let mut headers: Vec<(String, String)> = Vec::new();
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 {
            break;
        }
        let h = header.trim();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let value = v.trim().to_string();
            if key == "content-length" {
                length = value.parse().unwrap_or(0).min(MAX_BODY);
            }
            headers.push((key, value));
        }
    }
    let mut body = vec![0u8; length];
    if length > 0 {
        reader.read_exact(&mut body)?;
    }
    let (path, query) = split_query(&target);
    let req = Request { method, path, query, body, headers };

    // A browser page from anywhere else must not drive the filesystem.
    let origin = req.header("origin").map(|s| s.to_string());
    let allowed = origin.as_deref().map(origin_allowed).unwrap_or(true);
    if !allowed {
        let out = reply(
            403,
            "application/json",
            json!({"ok": false, "error": "cross-origin request refused"})
                .to_string()
                .into_bytes(),
        );
        return send(&mut stream, out, None);
    }

    let out = route(&req);
    send(&mut stream, out, origin.as_deref())
}

fn send(stream: &mut TcpStream, out: Reply, origin: Option<&str>) -> std::io::Result<()> {
    let len = match &out.body {
        Body::Bytes(b) => b.len() as u64,
        Body::File { len, .. } => *len,
    };
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        out.status,
        reason(out.status),
        out.ctype,
        len
    );
    // Echo only loopback origins; never hand out a wildcard.
    if let Some(o) = origin {
        head.push_str(&format!(
            "Access-Control-Allow-Origin: {}\r\nVary: Origin\r\nAccess-Control-Allow-Headers: Content-Type, Range\r\nAccess-Control-Allow-Methods: GET,POST,OPTIONS\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n",
            o
        ));
    }
    for (k, v) in &out.extra {
        head.push_str(&format!("{}: {}\r\n", k, v));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    match out.body {
        Body::Bytes(b) => stream.write_all(&b)?,
        Body::File { path, start, len } => stream_range(stream, &path, start, len)?,
    }
    stream.flush()
}

/// Copy `len` bytes from `start` straight to the socket in fixed chunks.
fn stream_range(
    stream: &mut TcpStream,
    path: &std::path::Path,
    start: u64,
    len: u64,
) -> std::io::Result<()> {
    use std::io::Seek;
    let mut file = std::fs::File::open(path)?;
    file.seek(std::io::SeekFrom::Start(start))?;
    let mut remaining = len;
    let mut buf = vec![0u8; 256 * 1024];
    while remaining > 0 {
        let want = remaining.min(buf.len() as u64) as usize;
        let n = file.read(&mut buf[..want])?;
        if n == 0 {
            break;
        }
        stream.write_all(&buf[..n])?;
        remaining -= n as u64;
    }
    Ok(())
}

fn ok(v: Value) -> Reply {
    reply(200, "application/json", json!({"ok": true, "data": v}).to_string().into_bytes())
}

fn err(msg: impl Into<String>) -> Reply {
    let m = msg.into();
    reply(200, "application/json", json!({"ok": false, "error": m}).to_string().into_bytes())
}

fn route(req: &Request) -> Reply {
    if req.method == "OPTIONS" {
        return reply(200, "text/plain", Vec::new());
    }
    let get = req.arg("path").unwrap_or_else(listing::home_dir);
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/bootstrap") => {
            // `?path=` lets the browser preview start at a folder, like an
            // argument on the command line does for the desktop window.
            let start: Vec<String> = req.arg("path").into_iter().collect();
            ok(finder_core::bootstrap::bootstrap_with("dev", &start))
        }
        ("GET", "/api/list") => match listing::list_dir(&get) {
            Ok(listing) => ok(json!(listing)),
            Err(e) => err(e),
        },
        ("GET", "/api/search") => {
            let root = req.arg("root").unwrap_or_else(listing::home_dir);
            let q = req.arg("q").unwrap_or_default();
            let limit = req.arg("limit").and_then(|v| v.parse().ok()).unwrap_or(400);
            match listing::search(&root, &q, limit) {
                Ok(items) => ok(json!(items)),
                Err(e) => err(e),
            }
        }
        ("GET", "/api/info") => {
            let tags = store::all_tags()
                .get(&listing::resolve(&req.arg("path").unwrap_or_default()).to_string_lossy().to_string())
                .cloned()
                .unwrap_or_default();
            match preview::info(&get, tags) {
                Ok(i) => ok(json!(i)),
                Err(e) => err(e),
            }
        }
        ("GET", "/api/preview") => match preview::payload(&get) {
            Ok(v) => ok(v),
            Err(e) => err(e),
        },
        ("GET", "/api/raw") => raw_payload(&get, req.header("range")),
        ("GET", "/api/text") => {
            let max = req.arg("max").and_then(|v| v.parse().ok()).unwrap_or(400 * 1024);
            match preview::read_text(&get, max) {
                Ok(t) => ok(json!(t)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/mount") => {
            match finder_core::volumes::mount(&req.str_body("target")) {
                Ok(p) => ok(json!(p)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/unmount") => {
            match finder_core::volumes::unmount(&req.str_body("target")) {
                Ok(_) => ok(json!(true)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/eject") => {
            match actions::eject_volume(&req.str_body("path")) {
                Ok(_) => ok(json!(true)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/empty-trash") => match actions::empty_trash() {
            Ok(n) => ok(json!(n)),
            Err(e) => err(e),
        },
        ("GET", "/api/trash/list") => match trashbin::list() {
            Ok(items) => ok(json!(items)),
            Err(e) => err(e),
        },
        ("GET", "/api/trash/summary") => match trashbin::summary() {
            Ok(s) => ok(json!(s)),
            Err(e) => err(e),
        },
        ("POST", "/api/trash/restore") => match trashbin::restore(&req.paths_body()) {
            Ok(n) => ok(json!(n)),
            Err(e) => err(e),
        },
        ("POST", "/api/trash/purge") => match trashbin::purge(&req.paths_body()) {
            Ok(n) => ok(json!(n)),
            Err(e) => err(e),
        },
        ("GET", "/api/tags") => ok(json!(store::all_tags())),
        ("GET", "/api/recent") => ok(json!(store::recent_files(24))),
        ("GET", "/api/volumes") => ok(json!(volumes::volumes())),
        ("POST", "/api/mkdir") => {
            match actions::create_dir(&req.str_body("parent"), &req.str_body("name")) {
                Ok(p) => ok(json!(p)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/rename") => {
            match actions::rename(&req.str_body("path"), &req.str_body("name")) {
                Ok(p) => ok(json!(p)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/copy") => match actions::copy_paths(&req.paths_body(), &req.str_body("dest")) {
            Ok(v) => ok(json!(v)),
            Err(e) => err(e),
        },
        ("POST", "/api/move") => match actions::move_paths(&req.paths_body(), &req.str_body("dest")) {
            Ok(v) => ok(json!(v)),
            Err(e) => err(e),
        },
        ("POST", "/api/trash") => match actions::trash_paths(&req.paths_body()) {
            Ok(n) => ok(json!(n)),
            Err(e) => err(e),
        },
        ("POST", "/api/delete") => match actions::delete_paths(&req.paths_body()) {
            Ok(n) => ok(json!(n)),
            Err(e) => err(e),
        },
        ("POST", "/api/duplicate") => match actions::duplicate_path(&req.str_body("path")) {
            Ok(p) => ok(json!(p)),
            Err(e) => err(e),
        },
        ("POST", "/api/tag") => {
            let add = req.json_body().get("add").and_then(|v| v.as_bool()).unwrap_or(true);
            match store::set_tag(&req.str_body("path"), &req.str_body("tag"), add) {
                Ok(t) => ok(json!(t.tags)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/conflicts") => {
            let body = req.json_body();
            let names: Vec<String> = body
                .get("names")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            ok(json!(transfer::conflicts(&names, &req.str_body("dest"))))
        }
        ("POST", "/api/transfer") => {
            let kind = match req.str_body("kind").as_str() {
                "move" => transfer::JobKind::Move,
                _ => transfer::JobKind::Copy,
            };
            let mode = match req.str_body("mode").as_str() {
                "replace" => transfer::ConflictMode::Replace,
                "skip" => transfer::ConflictMode::Skip,
                _ => transfer::ConflictMode::Rename,
            };
            match transfer::start(kind, req.paths_body(), req.str_body("dest"), mode) {
                Ok(id) => ok(json!(id)),
                Err(e) => err(e),
            }
        }
        ("GET", "/api/job") => {
            let id = req.arg("id").unwrap_or_default();
            match transfer::status(&id) {
                Some(s) => ok(json!(s)),
                None => err("That transfer is no longer running."),
            }
        }
        ("POST", "/api/job/cancel") => ok(json!(transfer::cancel(&req.str_body("id")))),
        ("POST", "/api/job/forget") => {
            transfer::forget(&req.str_body("id"));
            ok(json!(true))
        }
        ("GET", "/api/undo") => match finder_core::undo::peek() {
            Some(entry) => ok(json!({"label": entry.label, "op": entry.op})),
            None => ok(Value::Null),
        },
        ("POST", "/api/undo") => match finder_core::undo::undo_last() {
            Ok(label) => ok(json!(label)),
            Err(e) => err(e),
        },
        ("GET", "/api/redo") => match finder_core::undo::redo_peek() {
            Some(entry) => ok(json!({"label": entry.label, "op": entry.op})),
            None => ok(Value::Null),
        },
        ("POST", "/api/redo") => match finder_core::undo::redo_last() {
            Ok(label) => ok(json!(label)),
            Err(e) => err(e),
        },
        ("POST", "/api/rename-batch") => {
            let body = req.json_body();
            let rule: rename::RenameRule = serde_json::from_value(
                body.get("rule").cloned().unwrap_or(Value::Null),
            )
            .unwrap_or_default();
            let paths = req.paths_body();
            if body.get("dry_run").and_then(|v| v.as_bool()).unwrap_or(true) {
                ok(json!(rename::preview(&paths, &rule)))
            } else {
                match rename::apply(&paths, &rule) {
                    Ok(done) => ok(json!(done)),
                    Err(e) => err(e),
                }
            }
        }
        ("POST", "/api/compress") => {
            match archive::compress(&req.paths_body(), &req.str_body("dest")) {
                Ok(p) => ok(json!(p)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/extract") => {
            let paths = req.paths_body();
            let Some(first) = paths.first() else {
                return err("Nothing to extract.");
            };
            let dest = req
                .str_body("dest")
                .is_empty()
                .then(|| listing::resolve(first).parent().map(|p| p.to_string_lossy().to_string()))
                .flatten()
                .unwrap_or_else(|| req.str_body("dest"));
            let mut created = Vec::new();
            for archive in &paths {
                match archive::extract(archive, &dest) {
                    Ok(mut items) => created.append(&mut items),
                    Err(e) => return err(e),
                }
            }
            ok(json!(created))
        }
        ("GET", "/api/apps") => ok(json!(finder_core::apps::applications_for(&get))),
        ("POST", "/api/clipboard") => {
            let body = req.json_body();
            let as_text = body.get("as_text").and_then(|v| v.as_bool()).unwrap_or(false);
            let cut = body.get("cut").and_then(|v| v.as_bool()).unwrap_or(false);
            let paths = req.paths_body();
            let result = if as_text {
                finder_core::clipboard::set_text(&finder_core::clipboard::text_for(&paths))
            } else {
                finder_core::clipboard::copy_files(&paths, cut)
            };
            match result {
                Ok(_) => ok(json!(true)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/connect-server") => {
            match finder_core::volumes::connect(&req.str_body("address")) {
                Ok(path) => ok(json!(path)),
                Err(e) => err(e),
            }
        }
        ("GET", "/api/thumbnail") => match finder_core::thumbs::ensure(&get) {
            Ok(path) => ok(json!(path)),
            Err(e) => err(e),
        },
        ("POST", "/api/open-with") => {
            match finder_core::apps::open_with(&req.str_body("path"), &req.str_body("app")) {
                Ok(_) => ok(json!(true)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/terminal") => {
            match finder_core::apps::open_terminal(&req.str_body("path")) {
                Ok(_) => ok(json!(true)),
                Err(e) => err(e),
            }
        }
        ("POST", "/api/opened") => {
            let p = req.str_body("path");
            match store::remember_opened(&p) {
                Ok(_) => match finder_core::apps::open_best(&p) {
                    Ok(_) => ok(json!(true)),
                    Err(e) => err(e),
                },
                Err(e) => err(e),
            }
        }
        ("POST", "/api/open-default") => {
            let p = req.str_body("path");
            let _ = store::remember_opened(&p);
            match actions::open_with_system(&p) {
                Ok(_) => ok(json!(true)),
                Err(e) => err(e),
            }
        }
        _ => reply(
            404,
            "application/json",
            json!({"ok": false, "error": "unknown route"}).to_string().into_bytes(),
        ),
    }
}

/// Parse a single `bytes=` range into an inclusive `(start, end)`.
/// `Ok(None)` means "no range requested"; `Err(())` means unsatisfiable.
fn parse_range(header: Option<&str>, total: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(raw) = header else { return Ok(None) };
    let Some(list) = raw.trim().strip_prefix("bytes=") else {
        return Ok(None);
    };
    let spec = list.split(',').next().unwrap_or("").trim();
    let Some((from, to)) = spec.split_once('-') else {
        return Ok(None);
    };
    if total == 0 {
        return Err(());
    }
    let (start, end) = if from.trim().is_empty() {
        // "bytes=-500": the last 500 bytes.
        let n: u64 = to.trim().parse().map_err(|_| ())?;
        let n = n.min(total);
        (total - n, total - 1)
    } else {
        let s: u64 = from.trim().parse().map_err(|_| ())?;
        let e: u64 = if to.trim().is_empty() {
            total - 1
        } else {
            to.trim().parse().map_err(|_| ())?
        };
        (s, e.min(total - 1))
    };
    if start > end || start >= total {
        return Err(());
    }
    Ok(Some((start, end)))
}

fn raw_payload(path: &str, range: Option<&str>) -> Reply {
    let p = listing::resolve(path);
    let ext = p
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let meta = match std::fs::metadata(&p) {
        Ok(m) => m,
        Err(e) => return reply(404, "text/plain", format!("can't read: {}", e).into_bytes()),
    };
    if !meta.is_file() {
        return reply(404, "text/plain", b"not a file".to_vec());
    }
    let total = meta.len();
    // Streamed from disk in chunks, so previewing a huge file is cheap and
    // media can seek (the whole file used to be read into memory).
    let (start, len, status) = match parse_range(range, total) {
        Ok(Some((s, e))) => (s, e - s + 1, 206),
        Ok(None) => (0, total, 200),
        Err(()) => {
            return Reply {
                status: 416,
                ctype: "text/plain",
                body: Body::Bytes(Vec::new()),
                extra: vec![("Content-Range", format!("bytes */{}", total))],
            }
        }
    };
    {
        {
            let ctype = mime_for(&ext);
            // Static strings only, so the lifetime works out.
            let ctype: &'static str = match ctype {
                "application/pdf" => "application/pdf",
                "video/mp4" => "video/mp4",
                "video/webm" => "video/webm",
                "video/quicktime" => "video/quicktime",
                "video/x-matroska" => "video/x-matroska",
                "audio/mpeg" => "audio/mpeg",
                "audio/wav" => "audio/wav",
                "audio/flac" => "audio/flac",
                "audio/mp4" => "audio/mp4",
                "audio/ogg" => "audio/ogg",
                "image/png" => "image/png",
                "image/jpeg" => "image/jpeg",
                "image/gif" => "image/gif",
                "image/webp" => "image/webp",
                "image/avif" => "image/avif",
                "image/bmp" => "image/bmp",
                "image/x-icon" => "image/x-icon",
                "image/svg+xml" => "image/svg+xml",
                _ => "application/octet-stream",
            };
            let mut extra = vec![("Accept-Ranges", "bytes".to_string())];
            if status == 206 {
                extra.push((
                    "Content-Range",
                    format!("bytes {}-{}/{}", start, start + len.saturating_sub(1), total),
                ));
            }
            Reply {
                status,
                ctype,
                body: Body::File { path: p, start, len },
                extra,
            }
        }
    }
}

fn split_query(target: &str) -> (String, Vec<(String, String)>) {
    let (path, rest) = target.split_once('?').unwrap_or((target, ""));
    let mut query = Vec::new();
    for pair in rest.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        query.push((url_decode(k), url_decode(v)));
    }
    (path.to_string(), query)
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}
