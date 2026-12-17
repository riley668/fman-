//! Small JSON side-car stores: colour tags and the recently-opened list.
//!
//! They live in `$XDG_STATE_HOME/finder-linux/` so they survive restarts and are
//! shared between the Tauri app and the dev server.

use crate::listing::resolve;
use crate::model::{RecentFile, TagStore};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

static LOCK: Mutex<()> = Mutex::new(());

pub const TAG_COLORS: [&str; 7] = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];

fn state_dir() -> PathBuf {
    let base = std::env::var("XDG_STATE_HOME")
        .ok()
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".local/state")))
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    let dir = base.join("finder-linux");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn tags_file() -> PathBuf {
    state_dir().join("tags.json")
}

fn recent_file() -> PathBuf {
    state_dir().join("recent.json")
}

pub fn read_tags() -> TagStore {
    let _guard = LOCK.lock();
    fs::read_to_string(tags_file())
        .ok()
        .and_then(|s| serde_json::from_str::<TagStore>(&s).ok())
        .unwrap_or_default()
}

pub fn set_tag(path: &str, tag: &str, add: bool) -> Result<TagStore, String> {
    let _guard = LOCK.lock();
    let mut store = fs::read_to_string(tags_file())
        .ok()
        .and_then(|s| serde_json::from_str::<TagStore>(&s).ok())
        .unwrap_or_default();
    let key = resolve(path).to_string_lossy().to_string();
    let tags = store.tags.entry(key.clone()).or_default();
    let tag = tag.to_ascii_lowercase();
    if add {
        if !tags.contains(&tag) {
            tags.push(tag);
        }
    } else {
        tags.retain(|t| t != &tag);
    }
    if tags.is_empty() {
        store.tags.remove(&key);
    }
    write_json(&tags_file(), &store)?;
    Ok(store)
}

pub fn all_tags() -> BTreeMap<String, Vec<String>> {
    read_tags().tags
}

/// Record a file as recently opened (called when the user opens it).
pub fn remember_opened(path: &str) -> Result<(), String> {
    let _guard = LOCK.lock();
    let key = resolve(path);
    let mut list: Vec<RecentFile> = fs::read_to_string(recent_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    list.retain(|r| r.path != key.to_string_lossy());
    let entry = crate::listing::entry_of(&key);
    list.insert(
        0,
        RecentFile {
            path: entry.path,
            name: entry.name,
            modified: entry.modified,
            is_dir: entry.is_dir,
            kind: entry.kind,
            source: "opened".to_string(),
        },
    );
    list.truncate(60);
    write_json(&recent_file(), &list)
}

/// Recently opened files: our own log plus the desktop's recently-used.xbel.
pub fn recent_files(limit: usize) -> Vec<RecentFile> {
    let limit = if limit == 0 { 24 } else { limit };
    let mut out: Vec<RecentFile> = fs::read_to_string(recent_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    for item in xbel_recent() {
        if out.iter().any(|r| r.path == item.path) {
            continue;
        }
        out.push(item);
    }
    out.retain(|r| std::path::Path::new(&r.path).exists());
    out.truncate(limit);
    out
}

fn xbel_recent() -> Vec<RecentFile> {
    let mut path = dirs::data_dir().unwrap_or_else(|| PathBuf::from("/tmp"));
    path.push("recently-used.xbel");
    let Ok(xml) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    // Deliberately tiny scanner: the file is a flat list of <bookmark href="..."
    // modified="..."> elements, so no XML parser is needed.
    for chunk in xml.split("<bookmark ").skip(1) {
        let Some(href) = attr(chunk, "href") else { continue };
        if !href.starts_with("file://") {
            continue;
        }
        let decoded = percent_decode(href.trim_start_matches("file://"));
        let p = PathBuf::from(&decoded);
        if !p.exists() {
            continue;
        }
        let entry = crate::listing::entry_of(&p);
        out.push(RecentFile {
            path: entry.path,
            name: entry.name,
            modified: parse_iso(attr(chunk, "modified").unwrap_or_default()),
            is_dir: entry.is_dir,
            kind: entry.kind,
            source: "system".to_string(),
        });
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out.truncate(40);
    out
}

fn attr(chunk: &str, key: &str) -> Option<String> {
    let needle = format!("{}=\"", key);
    let start = chunk.find(&needle)? + needle.len();
    let rest = &chunk[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// `2024-05-06T12:34:56Z` -> epoch millis (0 when unparseable).
fn parse_iso(s: String) -> i64 {
    if s.len() < 19 {
        return 0;
    }
    let num = |a: usize, b: usize| s.get(a..b).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let (y, mo, d) = (num(0, 4), num(5, 7), num(8, 10));
    let (h, mi, se) = (num(11, 13), num(14, 16), num(17, 19));
    if y < 1970 {
        return 0;
    }
    // Days since epoch, accurate for the Gregorian calendar.
    let mut days = 0i64;
    for year in 1970..y {
        days += if is_leap(year) { 366 } else { 365 };
    }
    let months = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for m in 0..(mo.saturating_sub(1) as usize).min(12) {
        days += months[m];
        if m == 1 && is_leap(y) {
            days += 1;
        }
    }
    days += d.saturating_sub(1);
    ((days * 86_400) + h * 3_600 + mi * 60 + se) * 1000
}

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn write_json<T: serde::Serialize>(path: &PathBuf, value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(path, json).map_err(|e| format!("Could not save settings: {}", e))
}
