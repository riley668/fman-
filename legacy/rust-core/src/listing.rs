//! Reading the real filesystem: single entries, directory listings and search.

use crate::model::{kind_label, millis, DirListing, Entry};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

pub fn home_dir() -> String {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/".to_string())
}

/// Expand a leading `~` and normalise the path.
pub fn resolve(input: &str) -> PathBuf {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed == "~" {
        return PathBuf::from(home_dir());
    }
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
        format!("{}/{}", home_dir(), rest)
    } else {
        trimmed.to_string()
    };
    let p = PathBuf::from(expanded);
    let absolute = if p.is_absolute() {
        p
    } else {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")).join(p)
    };
    // Lexically normalise "." and ".." so the UI never shows /a/./b/../c.
    let mut out: Vec<std::ffi::OsString> = Vec::new();
    for comp in absolute.components() {
        use std::path::Component::*;
        match comp {
            Prefix(_) | Normal(_) => out.push(comp.as_os_str().to_owned()),
            RootDir => out.push("/".into()),
            ParentDir => {
                if out.len() > 1 {
                    out.pop();
                }
            }
            CurDir => {}
        }
    }
    if out.is_empty() {
        return PathBuf::from("/");
    }
    let joined: PathBuf = out.iter().collect();
    if !joined.is_absolute() {
        PathBuf::from("/").join(joined)
    } else {
        joined
    }
}

pub fn entry_of(path: &Path) -> Entry {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string());
    let ext = if path.is_dir() {
        String::new()
    } else {
        path.extension()
            .map(|s| s.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    };
    let sym_meta = fs::symlink_metadata(path);
    let is_symlink = sym_meta
        .as_ref()
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    let meta = fs::metadata(path).ok().or_else(|| sym_meta.ok());
    let broken = is_symlink && meta.is_none();
    let (is_dir, size, mode, readonly, modified, created, accessed) = match meta {
        Some(m) => {
            let mode = m.permissions().mode();
            (
                m.is_dir(),
                if m.is_dir() { 0 } else { m.len() },
                mode,
                mode & 0o200 == 0,
                millis(m.modified()),
                millis(m.created()),
                millis(m.accessed()),
            )
        }
        None => (false, 0, 0, false, 0, 0, 0),
    };
    Entry {
        hidden: name.starts_with('.') && name != "." && name != "..",
        name,
        path: path.to_string_lossy().to_string(),
        is_dir,
        is_symlink,
        broken,
        size,
        modified,
        created,
        accessed,
        mode,
        readonly,
        kind: kind_label(&ext, is_dir),
        thumb: if is_dir { None } else { crate::thumbs::thumb_for(path, &ext) },
        ext,
    }
}

pub fn list_dir(input: &str) -> Result<DirListing, String> {
    let path = resolve(input);
    let meta = fs::metadata(&path).map_err(|e| describe(&path, &e))?;
    if !meta.is_dir() {
        return Err(format!("{} is not a folder", path.to_string_lossy()));
    }
    let read = fs::read_dir(&path).map_err(|e| describe(&path, &e))?;
    let mut entries: Vec<Entry> = Vec::with_capacity(64);
    let mut hidden_count = 0usize;
    // Pictures with no cached artwork are queued for a background downscale;
    // the listing itself stays a pure cache lookup, so it never waits.
    let mut pending_thumbs: Vec<PathBuf> = Vec::new();
    for item in read {
        // An unreadable entry must not fail the whole listing.
        if let Ok(item) = item {
            let path = item.path();
            let entry = entry_of(&path);
            if entry.hidden {
                hidden_count += 1;
            }
            if entry.thumb.is_none() && crate::model::is_image_ext(&entry.ext) {
                pending_thumbs.push(path);
            }
            entries.push(entry);
        }
    }
    crate::thumbs::warm(pending_thumbs);
    let name = if path == Path::new("/") {
        "Macintosh HD".to_string()
    } else {
        path.file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string())
    };
    Ok(DirListing {
        parent: path.parent().map(|p| p.to_string_lossy().to_string()),
        name,
        path: path.to_string_lossy().to_string(),
        entries,
        hidden_count,
        readonly: meta.permissions().mode() & 0o200 == 0,
    })
}

/// Directories a search refuses to descend into. Version-control metadata,
/// build output and caches are slow and never what someone is looking for, and
/// the pseudo filesystems can hang or loop. (The previous filter was a
/// tautology that only ever skipped `node_modules`.)
fn skip_search_dir(name: &str, depth: usize) -> bool {
    if name.starts_with(".Trash") {
        return true;
    }
    if matches!(name, ".git" | "node_modules" | ".cache" | "lost+found" | "snap") {
        return true;
    }
    depth == 1 && matches!(name, "proc" | "sys" | "dev" | "run")
}

/// Recursive filename search below `root`. Bounded so huge trees stay fast.
pub fn search(root: &str, query: &str, limit: usize) -> Result<Vec<Entry>, String> {
    let root_path = resolve(root);
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let limit = if limit == 0 { 400 } else { limit.min(2000) };
    let mut out: Vec<Entry> = Vec::new();
    let walker = walkdir::WalkDir::new(&root_path)
        .max_depth(14)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            // Only directories are pruned: a *file* called "snap" or ".cache"
            // is a perfectly good search hit and used to be hidden.
            e.depth() == 0
                || !(e.file_type().is_dir()
                    && skip_search_dir(&e.file_name().to_string_lossy(), e.depth()))
        });
    for item in walker.flatten() {
        let name = item.file_name().to_string_lossy().to_lowercase();
        if name.contains(&needle) {
            let entry = entry_of(item.path());
            // Dotfiles are only returned when the query itself has a dot.
            if entry.hidden && !needle.starts_with('.') {
                continue;
            }
            out.push(entry);
            if out.len() >= limit {
                break;
            }
        }
    }
    Ok(out)
}

/// Count direct children quickly (used by Get Info).
pub fn count_items(path: &Path) -> Option<usize> {
    fs::read_dir(path).ok().map(|r| r.count())
}

fn describe(path: &Path, err: &std::io::Error) -> String {
    let p = path.to_string_lossy();
    match err.kind() {
        std::io::ErrorKind::NotFound => format!("“{}” can’t be found.", p),
        std::io::ErrorKind::PermissionDenied => {
            format!("You don’t have permission to view “{}”.", p)
        }
        _ => format!("“{}” could not be opened: {}", p, err),
    }
}
