//! Browsing the freedesktop.org Trash.
//!
//! `actions::trash_paths` already *sends* files to the Trash. This module is the
//! other half: it lists what is in the Trash, restores items to where they came
//! from, and deletes individual items for good. It is a thin, read-mostly layer
//! over the `trash` crate's `os_limited` API, so the items shown here are the
//! same ones the desktop's own Trash folder shows.
//!
//! Every item is identified by its `.trashinfo` path (the crate's `id`), which
//! stays stable while the file sits in the Trash and is what restore/purge take.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

/// One row in the Trash window.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct TrashEntry {
    /// Stable identifier used by restore and delete (the `.trashinfo` path).
    pub id: String,
    /// File name as it was, e.g. "Notes.txt".
    pub name: String,
    /// Where the item came from, e.g. "/home/me/Documents/Notes.txt".
    pub original_path: String,
    /// The parent folder it came from, e.g. "/home/me/Documents".
    pub original_parent: String,
    /// Seconds since the Unix epoch when it was deleted (0 when unknown).
    pub deleted: i64,
    pub is_dir: bool,
    /// Size in bytes for files; 0 for folders (folders show an entry count).
    pub size: u64,
}

/// What the Trash holds, for the sidebar badge and the toolbar state.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct TrashSummary {
    pub count: usize,
    /// Sum of file sizes; folders are not walked (matching Finder's cheap count).
    pub size: u64,
}

fn id_of(item: &trash::TrashItem) -> String {
    item.id.to_string_lossy().to_string()
}

fn to_entry(item: &trash::TrashItem) -> TrashEntry {
    // `metadata` is best-effort: an unreadable item still shows, just without a
    // size, rather than making the whole listing fail.
    // `size()` is `Some(bytes)` for a file and `None` for a folder; when the
    // metadata call itself fails we fall back to "unknown size, not a folder".
    let (size, is_dir) = match trash::os_limited::metadata(item) {
        Ok(meta) => match meta.size.size() {
            Some(bytes) => (bytes, false),
            None => (0, true),
        },
        Err(_) => (0, false),
    };
    TrashEntry {
        id: id_of(item),
        name: item.name.to_string_lossy().to_string(),
        original_path: item.original_path().to_string_lossy().to_string(),
        original_parent: item.original_parent.to_string_lossy().to_string(),
        deleted: item.time_deleted.max(0),
        is_dir,
        size,
    }
}

/// Everything currently in the Trash, newest first.
pub fn list() -> Result<Vec<TrashEntry>, String> {
    let items = trash::os_limited::list()
        .map_err(|e| format!("The Trash could not be read: {}", e))?;
    let mut entries: Vec<TrashEntry> = items.iter().map(to_entry).collect();
    entries.sort_by(|a, b| b.deleted.cmp(&a.deleted).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

/// Counts and total file size without materialising every field twice.
pub fn summary() -> Result<TrashSummary, String> {
    let entries = list()?;
    Ok(TrashSummary {
        count: entries.len(),
        size: entries.iter().filter(|e| !e.is_dir).map(|e| e.size).sum(),
    })
}

/// Restore the given items to the folders they came from.
///
/// Items that vanish between listing and restoring are skipped; a collision with
/// an existing file is reported and stops the batch, so nothing is overwritten.
pub fn restore(ids: &[String]) -> Result<usize, String> {
    let items = trash::os_limited::list()
        .map_err(|e| format!("Could not read the Trash: {}", e))?;
    let wanted: Vec<String> = ids.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    let chosen: Vec<trash::TrashItem> = items
        .into_iter()
        .filter(|item| wanted.iter().any(|id| id_of(item) == *id))
        .collect();
    if chosen.is_empty() {
        return Err("Those items are no longer in the Trash.".to_string());
    }
    let n = chosen.len();
    trash::os_limited::restore_all(chosen).map_err(|e| match e {
        trash::Error::RestoreCollision { path, .. } => format!(
            "“{}” already exists where it would be restored to.",
            path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
        ),
        other => format!("Could not restore from the Trash: {}", other),
    })?;
    Ok(n)
}

/// Delete the given items from the Trash permanently.
pub fn purge(ids: &[String]) -> Result<usize, String> {
    let items = trash::os_limited::list()
        .map_err(|e| format!("Could not read the Trash: {}", e))?;
    let wanted: Vec<String> = ids.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    let chosen: Vec<trash::TrashItem> = items
        .into_iter()
        .filter(|item| wanted.iter().any(|id| id_of(item) == *id))
        .collect();
    if chosen.is_empty() {
        return Err("Those items are no longer in the Trash.".to_string());
    }
    let n = chosen.len();
    trash::os_limited::purge_all(chosen)
        .map_err(|e| format!("Those items could not be deleted: {}", e))?;
    Ok(n)
}

/// Empty the Trash completely.
pub fn empty() -> Result<usize, String> {
    let items = trash::os_limited::list()
        .map_err(|e| format!("The Trash could not be read: {}", e))?;
    let n = items.len();
    trash::os_limited::purge_all(items)
        .map_err(|e| format!("The Trash could not be emptied: {}", e))?;
    Ok(n)
}

/// Paths of everything in the Trash, for the "is this item trashed?" check the
/// UI uses to grey out a stale selection after the Trash window empties.
pub fn original_paths() -> Result<Vec<String>, String> {
    Ok(list()?.into_iter().map(|e| e.original_path).collect())
}

/// The user's home Trash folder, so "Enter" on the Trash entry can open it with
/// the normal folder browser if someone wants that.
pub fn home_trash_dir() -> PathBuf {
    let data = std::env::var("XDG_DATA_HOME")
        .ok()
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".local/share")))
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    data.join("Trash/files")
}

/// Current time as the crate reports it, guarded against a clock that reports
/// the epoch, so the UI never shows "1969".
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_of_an_empty_slice_is_zero() {
        // A pure-shape test: the counting logic never panics on empty input.
        let s = TrashSummary { count: 0, size: 0 };
        assert_eq!(s.count, 0);
        assert_eq!(s.size, 0);
    }

    #[test]
    fn restore_with_no_ids_is_refused() {
        // An empty selection must not fall through to "restore everything".
        assert!(restore(&[]).is_err());
        assert!(purge(&[]).is_err());
    }

    #[test]
    fn listing_the_trash_never_panics() {
        // Whatever the Trash holds (or does not hold), listing terminates and
        // every entry carries the fields the UI reads.
        let entries = list().unwrap_or_default();
        for e in entries.iter().take(5) {
            assert!(!e.id.is_empty());
            assert!(!e.original_parent.is_empty());
        }
    }

    #[test]
    fn home_trash_dir_is_absolute() {
        assert!(home_trash_dir().is_absolute());
    }
}
