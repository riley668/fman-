//! Quick Look support: text snippets, base64 payloads and Get Info metadata.

use crate::listing::resolve;
use crate::model::{kind_label, millis, mime_for, InfoReport};
use base64::Engine;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::os::unix::fs::{MetadataExt, PermissionsExt};

const TINY: u64 = 32 * 1024;

/// Read up to `max` bytes as UTF-8 (lossy) text.
pub fn read_text(input: &str, max: usize) -> Result<String, String> {
    let path = resolve(input);
    let limit = if max == 0 { 512 * 1024 } else { max };
    let file = fs::File::open(&path).map_err(|e| format!("Can’t read “{}”: {}", path.display(), e))?;
    let mut buf = Vec::with_capacity(TINY.min(limit as u64) as usize);
    file.take(limit as u64)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    // Strip a UTF-8 BOM if present.
    let body = if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &buf[3..]
    } else {
        &buf[..]
    };
    Ok(String::from_utf8_lossy(body).to_string())
}

/// The first bytes of a file, for hex dumps and binary detection in Quick Look.
pub fn read_bytes(input: &str, max: usize) -> Result<Vec<u8>, String> {
    let path = resolve(input);
    let file = fs::File::open(&path).map_err(|e| format!("Can’t read “{}”: {}", path.display(), e))?;
    let mut buf = Vec::new();
    file.take(max as u64)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

/// Base64 payload plus mime type for inline previews.
pub fn read_base64(input: &str, max: u64) -> Result<(String, String), String> {
    let path = resolve(input);
    let meta = fs::metadata(&path).map_err(|e| format!("Can’t read “{}”: {}", path.display(), e))?;
    if meta.len() > max {
        return Err(format!(
            "“{}” is too large to preview ({}).",
            path.file_name().unwrap_or_default().to_string_lossy(),
            crate::format_size(meta.len())
        ));
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    let ext = path
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mime = if ext == "svg" {
        // Serve SVG as text so the webview can render it safely.
        "image/svg+xml".to_string()
    } else {
        mime_for(&ext).to_string()
    };
    Ok((base64::engine::general_purpose::STANDARD.encode(bytes), mime))
}

fn mode_string(mode: u32) -> String {
    let mut s = String::with_capacity(10);
    s.push(if mode & 0o40000 != 0 { 'd' } else { '-' });
    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 0o7;
        s.push(if bits & 4 != 0 { 'r' } else { '-' });
        s.push(if bits & 2 != 0 { 'w' } else { '-' });
        s.push(if bits & 1 != 0 { 'x' } else { '-' });
    }
    s
}

/// Recursive size and item count below `path`, for Get Info.
///
/// Bounded by `budget` entries so a folder holding a million files answers in
/// well under a second instead of freezing the window. Returns
/// `(bytes, entries, complete)`.
fn tree_size(path: &Path, budget: usize) -> (u64, usize, bool) {
    let mut bytes = 0u64;
    let mut count = 0usize;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(read) = fs::read_dir(&dir) else { continue };
        for item in read.flatten() {
            if count >= budget {
                return (bytes, count, false);
            }
            // Never follow a symlink: it would double count, or loop forever.
            let Ok(meta) = fs::symlink_metadata(item.path()) else { continue };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                count += 1;
                stack.push(item.path());
            } else {
                count += 1;
                bytes += meta.len();
            }
        }
    }
    (bytes, count, true)
}

fn lookup_id(file: &str, id: u32) -> Option<String> {
    let text = fs::read_to_string(file).ok()?;
    for line in text.lines() {
        let mut it = line.split(':');
        let name = it.next()?;
        let _pw = it.next()?;
        let uid = it.next()?;
        if uid.parse::<u32>().ok() == Some(id) {
            return Some(name.to_string());
        }
    }
    None
}

pub fn info(input: &str, tags: Vec<String>) -> Result<InfoReport, String> {
    let path = resolve(input);
    let meta = fs::symlink_metadata(&path)
        .map_err(|e| format!("“{}” can’t be found: {}", path.display(), e))?;
    let followed = fs::metadata(&path).ok();
    let is_symlink = meta.file_type().is_symlink();
    let is_dir = followed.as_ref().map(|m| m.is_dir()).unwrap_or(false);
    let ext = path
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mode = meta.permissions().mode();
    let target = if is_symlink {
        fs::read_link(&path)
            .ok()
            .map(|p| p.to_string_lossy().to_string())
    } else {
        None
    };
    // One walk, reused for both numbers.
    let (tree_bytes, tree_count, tree_complete) = if is_dir {
        tree_size(&path, 200_000)
    } else {
        (0, 0, true)
    };
    Ok(InfoReport {
        path: path.to_string_lossy().to_string(),
        name: path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "/".to_string()),
        kind: kind_label(&ext, is_dir),
        is_dir,
        is_symlink,
        target,
        size: if is_dir {
            tree_bytes
        } else {
            followed.as_ref().map(|m| m.len()).unwrap_or(0)
        },
        items: if is_dir { Some(tree_count) } else { None },
        partial: is_dir && !tree_complete,
        created: millis(meta.created()),
        modified: millis(meta.modified()),
        accessed: millis(meta.accessed()),
        mode_string: mode_string(mode),
        owner: lookup_id("/etc/passwd", meta.uid()).unwrap_or_else(|| meta.uid().to_string()),
        group: lookup_id("/etc/group", meta.gid()).unwrap_or_else(|| meta.gid().to_string()),
        writable: mode & 0o200 != 0,
        executable: mode & 0o100 != 0 || mode & 0o010 != 0 || mode & 0o001 != 0,
        tags,
    })
}

/// The payload the UI needs for a Quick Look / gallery preview.
pub fn payload(input: &str) -> Result<serde_json::Value, String> {
    use serde_json::json;
    let p = resolve(input);
    let ext = p
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let meta = fs::metadata(&p).map_err(|e| format!("Can’t read this item: {}", e))?;
    if crate::model::is_image_ext(&ext) {
        return Ok(json!({"kind": "image", "mime": mime_for(&ext), "size": meta.len()}));
    }
    if ext == "pdf" {
        return Ok(json!({"kind": "pdf", "mime": "application/pdf", "size": meta.len()}));
    }
    if crate::model::is_video_ext(&ext) {
        return Ok(json!({"kind": "video", "mime": mime_for(&ext), "size": meta.len()}));
    }
    if crate::model::is_audio_ext(&ext) {
        return Ok(json!({"kind": "audio", "mime": mime_for(&ext), "size": meta.len()}));
    }
    let known_text = crate::model::is_text_ext(&ext)
        || matches!(ext.as_str(), "html" | "htm" | "svg" | "csv");
    if known_text {
        let text = read_text(&p.to_string_lossy(), 400 * 1024)?;
        return Ok(json!({
            "kind": "text", "text": text, "size": meta.len(),
            "truncated": meta.len() > 400 * 1024
        }));
    }
    // Unknown extension: sniff whether the bytes look like text.
    let head = read_bytes(&p.to_string_lossy(), 4096)?;
    let binary = head.iter().take(2048).any(|b| *b == 0);
    if binary {
        Ok(json!({"kind": "binary", "size": meta.len(), "hex": hexdump(&head)}))
    } else {
        let text = read_text(&p.to_string_lossy(), 120 * 1024)?;
        Ok(json!({
            "kind": "text", "text": text, "size": meta.len(),
            "truncated": meta.len() > 120 * 1024
        }))
    }
}

/// A classic hex dump, used for files Quick Look cannot render.
pub fn hexdump(bytes: &[u8]) -> String {
    let mut out = String::new();
    for (i, chunk) in bytes.chunks(16).take(16).enumerate() {
        out.push_str(&format!("{:08x}  ", i * 16));
        for b in chunk {
            out.push_str(&format!("{:02x} ", b));
        }
        for _ in chunk.len()..16 {
            out.push_str("   ");
        }
        out.push_str(" |");
        for b in chunk {
            out.push(if *b >= 32 && *b < 127 { *b as char } else { '.' });
        }
        out.push_str("|\n");
    }
    out
}

/// Does this path exist and is it a directory?
pub fn is_dir(input: &str) -> bool {
    resolve(input).is_dir()
}
