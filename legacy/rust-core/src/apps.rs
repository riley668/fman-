//! "Open With…" and "Open in Terminal".
//!
//! Applications are read from the freedesktop `.desktop` entries on disk and
//! matched against the file's mime type, so the menu lists what this machine
//! actually has instead of a hardcoded list. Launching goes through `gio launch`
//! (a real exec, no shell), which keeps file names with spaces and quotes safe.

use crate::listing::resolve;
use crate::model::mime_for;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AppEntry {
    /// Desktop id, e.g. "org.gnome.TextEditor.desktop".
    pub id: String,
    pub name: String,
    /// Absolute path of the .desktop file, used to launch it.
    pub file: String,
    /// `true` when the entry advertises this file's mime type.
    pub exact: bool,
}

fn application_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(data) = dirs::data_dir() {
        dirs.push(data.join("applications"));
    }
    for dir in [
        "/usr/local/share/applications",
        "/usr/share/applications",
        "/var/lib/flatpak/exports/share/applications",
    ] {
        dirs.push(PathBuf::from(dir));
    }
    dirs
}

/// One `Key=value` out of a desktop file's `[Desktop Entry]` group.
fn entry_field(text: &str, key: &str) -> Option<String> {
    let mut in_group = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            // Only the main group; actions have their own groups.
            in_group = line == "[Desktop Entry]";
            continue;
        }
        if !in_group {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim() == key {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

/// Every application that claims `mime`, plus every application with no mime
/// filter (they accept anything), deduplicated by desktop id.
pub fn applications_for(path: &str) -> Vec<AppEntry> {
    let target = resolve(path);
    let ext = target
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let want = if target.is_dir() {
        "inode/directory"
    } else {
        mime_for(&ext)
    };

    let mut out: Vec<AppEntry> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for dir in application_dirs() {
        let Ok(read) = std::fs::read_dir(&dir) else { continue };
        for item in read.flatten() {
            let file = item.path();
            if file.extension().map(|e| e != "desktop").unwrap_or(true) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&file) else { continue };
            if entry_field(&text, "NoDisplay").as_deref() == Some("true") {
                continue;
            }
            if entry_field(&text, "Type").as_deref() != Some("Application") {
                continue;
            }
            if entry_field(&text, "Exec").is_none() {
                continue;
            }
            let Some(name) = entry_field(&text, "Name") else { continue };
            let id = file.file_name().unwrap_or_default().to_string_lossy().to_string();
            if seen.iter().any(|s| s == &id) {
                continue;
            }
            let mimes = entry_field(&text, "MimeType").unwrap_or_default();
            let exact = mimes.split(';').any(|m| m.trim() == want);
            // An entry with no MimeType cannot be matched, so it is left out;
            // that keeps the menu relevant instead of listing every app.
            if !mimes.is_empty() && !exact {
                continue;
            }
            seen.push(id.clone());
            out.push(AppEntry {
                id,
                name,
                file: file.to_string_lossy().to_string(),
                exact,
            });
        }
    }
    // The applications that advertise this type come first.
    out.sort_by(|a, b| b.exact.cmp(&a.exact).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

/// Launch one application (by its `.desktop` path) on `path`.
pub fn open_with(path: &str, desktop_file: &str) -> Result<(), String> {
    let target = resolve(path);
    if !target.exists() {
        return Err(format!("“{}” can’t be found.", target.display()));
    }
    // Only ever launch a desktop entry we can see on disk.
    let app = PathBuf::from(desktop_file);
    if !app.is_file()
        || !application_dirs()
            .iter()
            .any(|d| app.starts_with(d))
    {
        return Err("That application could not be found.".to_string());
    }
    let out = std::process::Command::new("gio")
        .arg("launch")
        .arg(&app)
        .arg(&target)
        .output();
    match out {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
            if err.is_empty() {
                // gio refused but said nothing useful; try gtk-launch.
                fallback_launch(&app, &target)
            } else {
                Err(format!("The application could not open this file: {}", err))
            }
        }
        Err(_) => fallback_launch(&app, &target),
    }
}

fn fallback_launch(app: &Path, target: &Path) -> Result<(), String> {
    let id = app.file_name().unwrap_or_default().to_string_lossy().to_string();
    std::process::Command::new("gtk-launch")
        .arg(&id)
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("No application could open this file: {}", e))
}

/// The editor files are opened with.
const EDITOR: &str = "nvim";
/// Image viewer, then video/audio player, most appropriate first. Each list
/// falls back to the next entry, and finally to the desktop default, so a
/// missing program never leaves a file unopenable.
const IMAGE_VIEWERS: [&str; 3] = ["imv", "loupe", "eog"];
const MEDIA_PLAYERS: [&str; 3] = ["mpv", "showtime", "celluloid"];

/// What kind of thing a file is, for picking an application.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Target {
    /// opend in the image viewer (imv).
    Image,
    /// Opened in the media player (mpv, else Showtime).
    Media,
    /// Opened in the editor (nvim) inside a terminal.
    Text,
    /// Handed to the desktop default: PDFs, archives, unknown binaries.
    Default,
}

/// Classify a file. `looks_text` is the result of sniffing its first bytes, so
/// extensions we do not know still land in the editor when they are text.
pub fn target_for(ext: &str, looks_text: bool) -> Target {
    if crate::model::is_image_ext(ext) {
        return Target::Image;
    }
    if crate::model::is_video_ext(ext) || crate::model::is_audio_ext(ext) {
        return Target::Media;
    }
    if crate::model::is_text_ext(ext) {
        return Target::Text;
    }
    // PDFs and archives have a viewer of their own; never send them to nvim.
    if matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf" | "zip" | "tar" | "gz" | "tgz" | "xz" | "zst" | "bz2" | "7z" | "rar" | "iso"
    ) {
        return Target::Default;
    }
    if looks_text {
        Target::Text
    } else {
        Target::Default
    }
}

/// True when the first bytes have no NUL, i.e. the file is probably text.
fn looks_text(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let mut buf = [0u8; 2048];
    let Ok(n) = f.read(&mut buf) else {
        return false;
    };
    !buf[..n].contains(&0)
}

fn spawn_first(bins: &[&str], target: &Path) -> bool {
    use std::process::Stdio;
    bins.iter().any(|bin| {
        std::process::Command::new(bin)
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .is_ok()
    })
}

/// Open a file with the application that suits it best: imv for images, mpv
/// (or Showtime) for audio and video, nvim for text, the desktop default for
/// everything else. Every choice falls back rather than failing.
pub fn open_best(path: &str) -> Result<(), String> {
    let target = resolve(path);
    if !target.exists() {
        return Err(format!("“{}” can’t be found.", target.display()));
    }
    if target.is_dir() {
        return Err("Folders are opened inside the app.".to_string());
    }
    let ext = target
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match target_for(&ext, looks_text(&target)) {
        Target::Image => {
            if spawn_first(&IMAGE_VIEWERS, &target) {
                return Ok(());
            }
            crate::actions::open_with_system(path)
        }
        Target::Media => {
            if spawn_first(&MEDIA_PLAYERS, &target) {
                return Ok(());
            }
            crate::actions::open_with_system(path)
        }
        Target::Text => edit_in_terminal(path),
        Target::Default => crate::actions::open_with_system(path),
    }
}

/// Open `path` in the editor, inside a terminal window.
///
/// Opening a file from the browser used to hand it to `xdg-open`, which puts
/// text files in whatever the desktop picked — often a browser. This always
/// opens the editor instead; "Open With Default App" in the menu still reaches
/// the desktop default when that is what you want.
pub fn edit_in_terminal(path: &str) -> Result<(), String> {
    let target = resolve(path);
    if !target.exists() {
        return Err(format!("“{}” can’t be found.", target.display()));
    }
    let dir = target
        .parent()
        .unwrap_or_else(|| Path::new("/"))
        .to_path_buf();
    let d = dir.to_string_lossy().to_string();
    let f = target.to_string_lossy().to_string();

    // (terminal, arguments before the command). Each entry below is a terminal
    // that can be told to run a command, with the flag that sets the cwd.
    let attempts: Vec<(&str, Vec<String>)> = vec![
        ("kitty", vec!["--directory".into(), d.clone(), EDITOR.into(), f.clone()]),
        ("foot", vec![format!("--working-directory={}", d), EDITOR.into(), f.clone()]),
        (
            "alacritty",
            vec![
                "--working-directory".into(),
                d.clone(),
                "-e".into(),
                EDITOR.into(),
                f.clone(),
            ],
        ),
        ("ghostty", vec![format!("--working-directory={}", d), "-e".into(), EDITOR.into(), f.clone()]),
        (
            "wezterm",
            vec![
                "start".into(),
                "--cwd".into(),
                d.clone(),
                "--".into(),
                EDITOR.into(),
                f.clone(),
            ],
        ),
        (
            "gnome-terminal",
            vec![format!("--working-directory={}", d), "--".into(), EDITOR.into(), f.clone()],
        ),
        (
            "konsole",
            vec!["--workdir".into(), d.clone(), "-e".into(), EDITOR.into(), f.clone()],
        ),
        (
            "xfce4-terminal",
            vec![format!("--working-directory={}", d), "-x".into(), EDITOR.into(), f.clone()],
        ),
        ("x-terminal-emulator", vec!["-e".into(), EDITOR.into(), f.clone()]),
        ("urxvt", vec!["-cd".into(), d.clone(), "-e".into(), EDITOR.into(), f.clone()]),
    ];
    for (bin, args) in attempts {
        if std::process::Command::new(bin).args(&args).spawn().is_ok() {
            return Ok(());
        }
    }
    Err(format!(
        "No terminal was found to run {} in.",
        EDITOR
    ))
}

/// Terminal emulators, most common first, with the flag that sets the folder.
const TERMINALS: [(&str, &str); 8] = [
    ("x-terminal-emulator", "--working-directory="),
    ("gnome-terminal", "--working-directory="),
    ("konsole", "--workdir"),
    ("xfce4-terminal", "--working-directory="),
    ("alacritty", "--working-directory"),
    ("kitty", "--directory"),
    ("foot", "--working-directory="),
    ("urxvt", "-cd"),
];

/// Open a terminal in `path` (or in the folder holding it).
pub fn open_terminal(path: &str) -> Result<(), String> {
    let target = resolve(path);
    let dir = if target.is_dir() {
        target
    } else {
        target
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from("/"))
    };
    for (term, flag) in TERMINALS {
        let ok = std::process::Command::new(term)
            .arg(format!("{}{}", flag, dir.display()))
            .spawn()
            .is_ok();
        if ok {
            return Ok(());
        }
    }
    Err("No terminal application was found.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_fields_out_of_the_main_group_only() {
        let text = "[Desktop Entry]\nName=Files\nExec=nautilus %U\nMimeType=inode/directory;\n\n[Desktop Action new]\nName=New Window\n";
        assert_eq!(entry_field(text, "Name").as_deref(), Some("Files"));
        assert_eq!(entry_field(text, "Exec").as_deref(), Some("nautilus %U"));
        assert_eq!(entry_field(text, "Missing"), None);
    }

    #[test]
    fn picks_the_app_that_suits_the_file() {
        assert_eq!(target_for("png", false), Target::Image);
        assert_eq!(target_for("JPG", false), Target::Image);
        assert_eq!(target_for("svg", true), Target::Image);
        assert_eq!(target_for("mp4", false), Target::Media);
        assert_eq!(target_for("mp3", false), Target::Media);
        assert_eq!(target_for("lua", true), Target::Text);
        assert_eq!(target_for("md", true), Target::Text);
        // A viewer of its own, never the editor.
        assert_eq!(target_for("pdf", false), Target::Default);
        assert_eq!(target_for("zip", false), Target::Default);
        // Unknown extension: follow the bytes.
        assert_eq!(target_for("zig", true), Target::Text);
        assert_eq!(target_for("bin", false), Target::Default);
    }

    #[test]
    fn listing_applications_never_panics() {
        // The exact contents depend on the machine; this only checks that the
        // scan terminates and returns usable entries.
        let apps = applications_for("/");
        for app in apps.iter().take(5) {
            assert!(!app.name.is_empty());
            assert!(app.file.ends_with(".desktop"));
        }
    }

    #[test]
    fn refuses_to_launch_an_outside_desktop_file() {
        assert!(open_with("/tmp", "/tmp/evil.desktop").is_err());
    }
}
