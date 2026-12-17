//! Putting the selected paths on the *system* clipboard.
//!
//! The app keeps its own clipboard (localStorage) so a copy in one window can be
//! pasted in another, but something outside the app — a terminal, an editor,
//! another file manager — only sees the desktop clipboard.
//!
//! Two flavours are published:
//!
//! * plain text, one path per line, so a paste in a terminal or an editor gives
//!   the path itself;
//! * the GNOME/Nautilus file formats, `text/uri-list` and
//!   `x-special/gnome-copied-files`, so ⌘C here followed by ⌘V in Files (or any
//!   other file manager) pastes the actual files.
//!
//! Offering several MIME types means a single process must own the selection,
//! and `wl-copy`/`xclip` only offer one type per run. GTK's
//! `Clipboard.set_with_data` can offer all of them, so a small Python GTK helper
//! is spawned for that and kept alive by GTK's main loop. When Python GTK is not
//! installed we fall back to plain text, which is exactly what the app did
//! before.

use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};

/// The text a copy should leave on the clipboard: one absolute path per line.
///
/// Surrounding whitespace and a trailing slash are dropped (`/` itself is kept),
/// and blank entries are ignored, so a stray space never lands on the clipboard.
pub fn text_for(paths: &[String]) -> String {
    clean(paths).join("\n")
}

fn clean(paths: &[String]) -> Vec<String> {
    paths
        .iter()
        .filter_map(|p| {
            let t = p.trim();
            if t.is_empty() {
                return None;
            }
            Some(if t == "/" { t.to_string() } else { t.trim_end_matches('/').to_string() })
        })
        .collect()
}

/// A `file://` URI for `path`, percent-encoding everything outside the URI
/// unreserved set (and `/`), so spaces survive a round trip through a file
/// manager or a browser.
pub fn uri_for(path: &str) -> String {
    let mut out = String::from("file://");
    for &b in path.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// `text/uri-list`: one `file://` URI per line, CRLF separated (RFC 2483).
pub fn uri_list_for(paths: &[String]) -> String {
    clean(paths).iter().map(|p| uri_for(p)).collect::<Vec<_>>().join("\r\n")
}

/// `x-special/gnome-copied-files`: the verb, then one URI per line.
pub fn gnome_copied_for(paths: &[String], cut: bool) -> String {
    let verb = if cut { "cut" } else { "copy" };
    let body: Vec<String> = clean(paths).iter().map(|p| uri_for(p)).collect();
    if body.is_empty() {
        String::new()
    } else {
        format!("{}\n{}", verb, body.join("\n"))
    }
}

fn run_with_stdin(cmd: &str, args: &[&str], text: &str) -> bool {
    let Ok(mut child) = Command::new(cmd)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(text.as_bytes());
    }
    matches!(child.wait(), Ok(status) if status.success())
}

/// Write `text` to the desktop clipboard. Fails when no clipboard tool exists.
pub fn set_text(text: &str) -> Result<(), String> {
    if text.is_empty() {
        return Err("There is nothing to copy.".to_string());
    }
    // Wayland first, then X11.
    let candidates: [(&str, &[&str]); 3] = [
        ("wl-copy", &[]),
        ("xclip", &["-selection", "clipboard"]),
        ("xsel", &["--clipboard", "--input"]),
    ];
    for (cmd, args) in candidates {
        if run_with_stdin(cmd, args, text) {
            return Ok(());
        }
    }
    Err("No clipboard tool (wl-copy, xclip or xsel) is installed.".to_string())
}

/// The GTK helper. It offers all three targets at once and then waits, because
/// the clipboard owner has to stay alive to answer the pasting app.
const GTK_HELPER: &str = r#"
import os, gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gtk, Gdk

payloads = {
    "text/plain;charset=utf-8": os.environ["FINDER_TEXT"].encode(),
    "text/plain": os.environ["FINDER_TEXT"].encode(),
    "text/uri-list": os.environ["FINDER_URIS"].encode(),
    "x-special/gnome-copied-files": os.environ["FINDER_GNOME"].encode(),
}
targets = [(mime, 0, i) for i, mime in enumerate(payloads)]

def get_cb(clipboard, selection_data, info, user_data):
    atom = selection_data.get_target()
    data = payloads.get(atom.name())
    if data is None:
        return False
    selection_data.set(atom, 8, data)
    return True

def clear_cb(clipboard, user_data):
    pass

clipboard = Gtk.Clipboard.get(Gdk.Atom.intern("CLIPBOARD", False))
clipboard.set_with_data(targets, get_cb, clear_cb)
Gtk.main()
"#;

/// Is a Python with GTK 3 importable? Checked once; the import costs ~80 ms but
/// only when the first copy happens.
fn python_gtk_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        Command::new("python3")
            .args([
                "-c",
                "import gi; gi.require_version('Gtk','3.0'); gi.require_version('Gdk','3.0'); from gi.repository import Gtk, Gdk",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

/// The helper owning the current selection, so a new copy can stop the old one
/// instead of leaving a process behind for every ⌘C.
static HELPER: Mutex<Option<Child>> = Mutex::new(None);

/// Offer the file formats through the GTK helper. Returns false when the helper
/// could not be started, so the caller can fall back to plain text.
fn set_multi(text: &str, uris: &str, gnome: &str) -> bool {
    if !python_gtk_available() {
        return false;
    }
    let spawned = Command::new("python3")
        .args(["-c", GTK_HELPER])
        .env("FINDER_TEXT", text)
        .env("FINDER_URIS", uris)
        .env("FINDER_GNOME", gnome)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    let Ok(child) = spawned else {
        return false;
    };
    let mut guard = HELPER.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut old) = guard.take() {
        let _ = old.kill();
        let _ = old.wait();
    }
    *guard = Some(child);
    true
}

/// Copy these paths to the desktop clipboard, one per line.
pub fn copy_paths(paths: &[String]) -> Result<(), String> {
    set_text(&text_for(paths))
}

/// Copy files the way Nautilus does: plain text plus `text/uri-list` and
/// `x-special/gnome-copied-files`, so other file managers can paste them.
pub fn copy_files(paths: &[String], cut: bool) -> Result<(), String> {
    let text = text_for(paths);
    if text.is_empty() {
        return Err("There is nothing to copy.".to_string());
    }
    let uris = uri_list_for(paths);
    let gnome = gnome_copied_for(paths, cut);
    if set_multi(&text, &uris, &gnome) {
        return Ok(());
    }
    // No Python GTK: plain text is still useful in a terminal or an editor.
    set_text(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_one_path_per_line() {
        let paths = vec![
            "/home/me/notes.txt".to_string(),
            "/home/me/a folder/".to_string(),
        ];
        assert_eq!(text_for(&paths), "/home/me/notes.txt\n/home/me/a folder");
    }

    #[test]
    fn blank_entries_are_dropped_and_root_is_kept() {
        assert_eq!(text_for(&[]), "");
        assert_eq!(text_for(&[" ".to_string()]), "");
        assert_eq!(text_for(&["/".to_string()]), "/");
        assert_eq!(
            text_for(&["/home/me/x.txt".to_string(), "  ".to_string(), "/tmp/".to_string()]),
            "/home/me/x.txt\n/tmp"
        );
        assert!(set_text("").is_err(), "empty text is refused before spawning");
    }

    #[test]
    fn uris_encode_spaces_and_keep_slashes() {
        assert_eq!(uri_for("/home/me/a b.txt"), "file:///home/me/a%20b.txt");
        assert_eq!(uri_for("/tmp/ü.txt"), "file:///tmp/%C3%BC.txt");
        assert_eq!(
            uri_list_for(&["/home/me/a b".to_string(), "/tmp/x".to_string()]),
            "file:///home/me/a%20b\r\nfile:///tmp/x"
        );
    }

    #[test]
    fn gnome_payload_starts_with_the_verb() {
        let paths = vec!["/home/me/a b.txt".to_string(), "/tmp/x".to_string()];
        assert_eq!(
            gnome_copied_for(&paths, false),
            "copy\nfile:///home/me/a%20b.txt\nfile:///tmp/x"
        );
        assert_eq!(
            gnome_copied_for(&paths, true),
            "cut\nfile:///home/me/a%20b.txt\nfile:///tmp/x"
        );
        assert_eq!(gnome_copied_for(&[], true), "");
    }
}
