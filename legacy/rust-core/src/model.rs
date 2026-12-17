//! Data types shared by the Tauri commands, the dev server and the frontend.

use serde::{Deserialize, Serialize};
use std::path::Path;

/// One row in a directory listing.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub broken: bool,
    pub size: u64,
    pub modified: i64,
    pub created: i64,
    pub accessed: i64,
    /// Unix permission bits, e.g. 0o644.
    pub mode: u32,
    pub readonly: bool,
    pub hidden: bool,
    pub ext: String,
    /// Human readable kind, e.g. "PNG image" or "Folder".
    pub kind: String,
    /// Cached artwork path for videos and Office documents (see `thumbs`).
    #[serde(default)]
    pub thumb: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DirListing {
    pub path: String,
    pub name: String,
    pub parent: Option<String>,
    pub entries: Vec<Entry>,
    pub hidden_count: usize,
    pub readonly: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Volume {
    pub id: String,
    pub name: String,
    /// Mount point when mounted, empty string when the device is unplugged.
    pub path: String,
    /// internal | volume | external | network | phone
    pub kind: String,
    pub total: u64,
    pub free: u64,
    pub removable: bool,
    pub mounted: bool,
    /// `/dev/sdb1` for block devices, `mtp://…` for phones.
    pub device: Option<String>,
    pub fs_type: Option<String>,
    pub transport: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct InfoReport {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub target: Option<String>,
    pub size: u64,
    pub items: Option<usize>,
    /// True when the folder walk hit its budget, so `size`/`items` are a floor.
    pub partial: bool,
    pub created: i64,
    pub modified: i64,
    pub accessed: i64,
    pub mode_string: String,
    pub owner: String,
    pub group: String,
    pub writable: bool,
    pub executable: bool,
    pub tags: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct TagStore {
    pub tags: std::collections::BTreeMap<String, Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct RecentFile {
    pub path: String,
    pub name: String,
    pub modified: i64,
    pub is_dir: bool,
    pub kind: String,
    pub source: String,
}

/// A cheap description of a path, used for breadcrumbs.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Crumb {
    pub name: String,
    pub path: String,
}

pub fn crumb_for(path: &Path) -> Crumb {
    let name = if path == Path::new("/") {
        "Macintosh HD".to_string()
    } else {
        path.file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string())
    };
    Crumb {
        name,
        path: path.to_string_lossy().to_string(),
    }
}

/// Millisecond timestamp helper.
pub fn millis(t: std::io::Result<std::time::SystemTime>) -> i64 {
    match t {
        Ok(t) => match t.duration_since(std::time::UNIX_EPOCH) {
            Ok(d) => d.as_millis() as i64,
            Err(_) => 0,
        },
        Err(_) => 0,
    }
}

/// A friendly "Kind" label, similar to what Finder prints in the Kind column.
pub fn kind_label(ext: &str, is_dir: bool) -> String {
    if is_dir {
        return "Folder".to_string();
    }
    let e = ext.to_ascii_lowercase();
    let label = match e.as_str() {
        "png" => "PNG image",
        "jpg" | "jpeg" => "JPEG image",
        "gif" => "GIF image",
        "webp" => "WebP image",
        "avif" => "AVIF image",
        "svg" => "SVG image",
        "bmp" => "Bitmap image",
        "tif" | "tiff" => "TIFF image",
        "heic" | "heif" => "HEIC image",
        "ico" => "Icon",
        "pdf" => "PDF document",
        "txt" => "Plain text",
        "md" | "markdown" => "Markdown document",
        "rst" => "reStructuredText",
        "json" => "JSON document",
        "jsonc" => "JSON document",
        "yaml" | "yml" => "YAML document",
        "toml" => "TOML document",
        "xml" => "XML document",
        "html" | "htm" => "HTML document",
        "css" => "CSS stylesheet",
        "scss" | "sass" => "Sass stylesheet",
        "js" | "mjs" | "cjs" => "JavaScript source",
        "jsx" => "React source",
        "ts" => "TypeScript source",
        "tsx" => "React TypeScript source",
        "rs" => "Rust source",
        "py" => "Python script",
        "rb" => "Ruby script",
        "go" => "Go source",
        "c" => "C source",
        "h" => "C header",
        "cpp" | "cc" | "cxx" | "hpp" => "C++ source",
        "java" => "Java source",
        "kt" => "Kotlin source",
        "swift" => "Swift source",
        "sh" | "bash" | "zsh" | "fish" => "Shell script",
        "lua" => "Lua script",
        "php" => "PHP script",
        "sql" => "SQL document",
        "csv" => "Comma separated values",
        "tsv" => "Tab separated values",
        "log" => "Log file",
        "conf" | "cfg" | "ini" => "Configuration",
        "zip" => "ZIP archive",
        "tar" => "Tar archive",
        "gz" | "tgz" => "Gzip archive",
        "xz" => "XZ archive",
        "bz2" => "Bzip2 archive",
        "7z" => "7-Zip archive",
        "rar" => "RAR archive",
        "deb" => "Debian package",
        "rpm" => "RPM package",
        "appimage" => "AppImage application",
        "flatpakref" => "Flatpak reference",
        "mp3" => "MP3 audio",
        "m4a" | "aac" => "AAC audio",
        "flac" => "FLAC audio",
        "wav" => "Wave audio",
        "ogg" | "oga" => "Ogg audio",
        "opus" => "Opus audio",
        "mp4" | "m4v" => "MPEG-4 movie",
        "mkv" => "Matroska movie",
        "webm" => "WebM movie",
        "mov" => "QuickTime movie",
        "avi" => "AVI movie",
        "ttf" | "otf" => "Font",
        "woff" | "woff2" => "Web font",
        "desktop" => "Launcher",
        "iso" => "Disc image",
        "dmg" => "Disk image",
        "epub" => "EPUB book",
        "doc" | "docx" => "Word document",
        "xls" | "xlsx" | "ods" => "Spreadsheet",
        "ppt" | "pptx" | "odp" => "Presentation",
        "odt" => "OpenDocument text",
        "gpg" | "asc" => "Encrypted file",
        "env" => "Environment file",
        "lock" => "Lock file",
        _ => "",
    };
    if !label.is_empty() {
        return label.to_string();
    }
    if e.is_empty() {
        "Document".to_string()
    } else if e.len() <= 5 {
        format!("{} file", e.to_ascii_uppercase())
    } else {
        "Document".to_string()
    }
}

/// Extensions the UI knows how to preview inline.
pub fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "bmp" | "ico" | "heic" | "heif"
    )
}

pub fn is_text_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "txt"
            | "md"
            | "markdown"
            | "rst"
            | "json"
            | "jsonc"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "html"
            | "htm"
            | "css"
            | "scss"
            | "sass"
            | "js"
            | "mjs"
            | "cjs"
            | "jsx"
            | "ts"
            | "tsx"
            | "rs"
            | "py"
            | "rb"
            | "go"
            | "c"
            | "h"
            | "cpp"
            | "cc"
            | "hpp"
            | "java"
            | "kt"
            | "swift"
            | "sh"
            | "bash"
            | "zsh"
            | "fish"
            | "lua"
            | "php"
            | "sql"
            | "csv"
            | "tsv"
            | "log"
            | "conf"
            | "cfg"
            | "ini"
            | "desktop"
            | "env"
    )
}

pub fn is_video_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp4" | "m4v" | "webm" | "mkv" | "mov" | "ogv"
    )
}

pub fn is_audio_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp3" | "wav" | "flac" | "m4a" | "aac" | "ogg" | "oga" | "opus"
    )
}

pub fn mime_for(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "ogg" | "oga" => "audio/ogg",
        "opus" => "audio/opus",
        "txt" | "log" | "md" | "json" | "rs" | "ts" | "tsx" | "js" | "css" | "html" => {
            "text/plain; charset=utf-8"
        }
        _ => "application/octet-stream",
    }
}
