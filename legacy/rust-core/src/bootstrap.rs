//! One startup payload for both front ends: where the user lives, what volumes
//! are mounted, which tags exist and which files were opened recently.

use crate::listing::{home_dir, resolve};
use crate::store;
use crate::volumes;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// Where the window should open, from the command line: `finder-linux
/// /home/me/Downloads`, or the `file://` URI a desktop launcher passes for
/// `%U`. A path to a file opens its folder with the file selected. Anything
/// unreadable is ignored so the app still starts at `$HOME`.
pub fn open_target(args: &[String]) -> Option<String> {
    for arg in args {
        let raw = arg.trim();
        if raw.is_empty() || raw.starts_with('-') {
            continue;
        }
        let path = match raw.strip_prefix("file://") {
            Some(rest) => match percent_decode(rest) {
                Some(p) => p,
                None => continue,
            },
            None if raw.contains("://") => continue,
            None => raw.to_string(),
        };
        let resolved = resolve(&path);
        if resolved.is_dir() {
            return Some(resolved.to_string_lossy().to_string());
        }
        if let Some(parent) = resolved.parent() {
            if parent.is_dir() {
                return Some(parent.to_string_lossy().to_string());
            }
        }
    }
    None
}

/// `%20` and friends, as used in `file://` URIs.
fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The folder the first tab should show.
pub fn start_dir(args: &[String]) -> String {
    open_target(args).unwrap_or_else(|| resolve(&home_dir()).to_string_lossy().to_string())
}

pub fn bootstrap(mode: &str) -> Value {
    bootstrap_with(mode, &[])
}

/// `bootstrap`, but honouring command-line arguments (the desktop entry passes
/// the folder that was double-clicked).
pub fn bootstrap_with(mode: &str, args: &[String]) -> Value {
    let start = PathBuf::from(start_dir(args));
    let home = home_dir();
    let mut dirs = Map::new();
    for (key, sub) in [
        ("home", ""),
        ("desktop", "Desktop"),
        ("documents", "Documents"),
        ("downloads", "Downloads"),
        ("pictures", "Pictures"),
        ("music", "Music"),
        ("videos", "Videos"),
        ("public", "Public"),
        ("templates", "Templates"),
    ] {
        let p = if sub.is_empty() {
            home.clone()
        } else {
            format!("{}/{}", home, sub)
        };
        if sub.is_empty() || Path::new(&p).is_dir() {
            dirs.insert(key.to_string(), json!(p));
        }
    }
    for candidate in [
        format!("{}/Applications", home),
        "/usr/share/applications".to_string(),
        "/var/lib/flatpak/exports/share/applications".to_string(),
    ] {
        if Path::new(&candidate).is_dir() {
            dirs.insert("applications".to_string(), json!(candidate));
            break;
        }
    }

    let hostname = std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| std::fs::read_to_string("/proc/sys/kernel/hostname").ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "linux".to_string());

    let user = std::env::var("USER")
        .or_else(|_| std::env::var("LOGNAME"))
        .unwrap_or_else(|_| "user".to_string());

    json!({
        "home": home,
        "dirs": dirs,
        "hostname": hostname,
        "user": user,
        "volumes": volumes::volumes(),
        "tags": store::all_tags(),
        "recent": store::recent_files(24),
        "cwd": start.to_string_lossy(),
        "mode": mode,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("finder-boot-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn opens_a_folder_passed_on_the_command_line() {
        let dir = scratch("dir");
        let arg = dir.to_string_lossy().to_string();
        assert_eq!(open_target(&[arg.clone()]), Some(arg));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opens_the_folder_of_a_file_argument() {
        let dir = scratch("file");
        let file = dir.join("note.txt");
        std::fs::write(&file, b"x").unwrap();
        let expected = dir.to_string_lossy().to_string();
        assert_eq!(open_target(&[file.to_string_lossy().to_string()]), Some(expected));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn understands_file_uris_and_ignores_flags() {
        let dir = scratch("uri");
        let uri = format!("file://{}", dir.to_string_lossy());
        assert_eq!(open_target(&["--flag".into(), uri]), Some(dir.to_string_lossy().to_string()));

        // A space, percent-encoded the way a desktop launcher sends it.
        let spaced = std::env::temp_dir().join(format!("finder-boot-sp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&spaced);
        std::fs::create_dir_all(&spaced).unwrap();
        let encoded = format!("file://{}", spaced.to_string_lossy().replace(' ', "%20"));
        assert_eq!(open_target(&[encoded]), Some(spaced.to_string_lossy().to_string()));

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&spaced);
    }

    #[test]
    fn falls_back_to_home_for_junk() {
        assert_eq!(open_target(&["/nope/does/not/exist".into()]), None);
        assert_eq!(open_target(&["mtp://phone".into()]), None);
        assert_eq!(open_target(&[]), None);
        assert!(Path::new(&start_dir(&[])).is_dir());
    }
}
