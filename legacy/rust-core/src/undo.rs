//! A small journal of the last filesystem operations, so Ctrl+Z works.
//!
//! Every mutating action in `actions`, `transfer` and `archive` pushes an entry
//! here. The journal lives in `$XDG_STATE_HOME/finder-linux/undo.json`, so undo
//! still works after a restart and across windows.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_ENTRIES: usize = 30;

static LOCK: Mutex<()> = Mutex::new(());

static OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Depth of "do not record this" — undo itself uses it so that reversing an
/// operation never journals the reversal.
static SUPPRESS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn suppressed() -> bool {
    SUPPRESS.load(std::sync::atomic::Ordering::Relaxed) > 0
}

/// Point the journal at another file. Only the tests use this.
pub fn set_journal(path: impl Into<PathBuf>) {
    let mut guard = OVERRIDE.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(path.into());
}

/// Test helper: a private journal plus a lock, so tests that inspect the
/// journal (and the worker threads they spawn) do not see each other.
#[cfg(test)]
pub fn isolate(tag: &str) -> std::sync::MutexGuard<'static, ()> {
    static TEST_LOCK: Mutex<()> = Mutex::new(());
    let guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = std::env::temp_dir().join(format!("finder-undo-{}-{}.json", tag, std::process::id()));
    let _ = fs::remove_file(&path);
    set_journal(path);
    guard
}

/// How to repeat an action that created things, recorded when the action runs
/// so `redo` can replay it without guessing.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "repeat")]
pub enum Repeat {
    /// Copy these `(from, to)` pairs again.
    Copy { pairs: Vec<(String, String)> },
    /// Re-create these (empty) folders.
    EmptyDirs { paths: Vec<String> },
    /// Unpack this archive into this folder again.
    Extract { archive: String, dest: String },
    /// Compress these paths to this archive again.
    Compress { paths: Vec<String>, dest: String },
}

/// One item that went to the Trash: its stable `.trashinfo` id plus the path it
/// came from (kept for journals written before ids were recorded).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TrashRef {
    pub id: String,
    pub path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "op")]
pub enum UndoOp {
    /// Paths this action created: delete them to undo.
    Create {
        paths: Vec<String>,
        /// Absent in journals written before redo existed, and for actions
        /// that cannot be replayed.
        #[serde(default)]
        repeat: Option<Repeat>,
    },
    /// Moves: (where the item is now, where it came from).
    Move { pairs: Vec<(String, String)> },
    /// Renames: (current name, previous name).
    Rename { pairs: Vec<(String, String)> },
    /// Items sent to the trash, by their original paths.
    Trash {
        paths: Vec<String>,
        /// Exact Trash ids when known; empty in journals from older versions.
        #[serde(default)]
        items: Vec<TrashRef>,
    },
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct UndoEntry {
    pub id: u64,
    /// Human description, e.g. "Copy 3 items to “docs”".
    pub label: String,
    pub at: i64,
    pub op: UndoOp,
}

/// The redo stack lives beside the undo journal.
fn redo_path() -> PathBuf {
    journal_path().with_extension("redo.json")
}

fn journal_path() -> PathBuf {
    if let Some(p) = OVERRIDE.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return p;
    }
    let base = std::env::var("XDG_STATE_HOME")
        .ok()
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".local/state")))
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    let dir = base.join("finder-linux");
    let _ = fs::create_dir_all(&dir);
    dir.join("undo.json")
}

fn read() -> Vec<UndoEntry> {
    fs::read_to_string(journal_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write(entries: &[UndoEntry]) {
    if let Ok(json) = serde_json::to_string_pretty(entries) {
        let _ = fs::write(journal_path(), json);
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn read_stack(path: PathBuf) -> Vec<UndoEntry> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_stack(path: PathBuf, entries: &[UndoEntry]) {
    if let Ok(json) = serde_json::to_string_pretty(entries) {
        let _ = fs::write(path, json);
    }
}

/// Record an operation. No-op when there is nothing to undo.
///
/// Any new action invalidates the redo stack, exactly like a text editor.
pub fn push(label: impl Into<String>, op: UndoOp) {
    let empty = match &op {
        UndoOp::Create { paths, .. } => paths.is_empty(),
        UndoOp::Move { pairs } => pairs.is_empty(),
        UndoOp::Rename { pairs } => pairs.is_empty(),
        UndoOp::Trash { paths, items } => paths.is_empty() && items.is_empty(),
    };
    if empty || suppressed() {
        return;
    }
    let _guard = LOCK.lock();
    write_stack(redo_path(), &[]);
    let mut entries = read();
    let id = entries.last().map(|e| e.id + 1).unwrap_or(1);
    entries.push(UndoEntry {
        id,
        label: label.into(),
        at: now_ms(),
        op,
    });
    if entries.len() > MAX_ENTRIES {
        let drop = entries.len() - MAX_ENTRIES;
        entries.drain(..drop);
    }
    write(&entries);
}

/// What a Ctrl+Z would undo, if anything.
pub fn peek() -> Option<UndoEntry> {
    read().last().cloned()
}

pub fn clear() {
    let _guard = LOCK.lock();
    write(&[]);
}

fn remove_path(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => {
            fs::remove_dir_all(path).map_err(|e| format!("{}: {}", path.display(), e))
        }
        Ok(_) => fs::remove_file(path).map_err(|e| format!("{}: {}", path.display(), e)),
        Err(_) => Ok(()), // already gone
    }
}

fn restore_from_trash(paths: &[String], refs: &[TrashRef]) -> Result<usize, String> {
    let items = trash::os_limited::list().map_err(|e| format!("Could not read the Trash: {}", e))?;
    let mut restore: Vec<trash::TrashItem> = Vec::new();
    let mut claimed: Vec<String> = Vec::new();

    // Journal entries carry the exact `.trashinfo` id, so the item restored is
    // the one that was deleted, even if a file of the same name was trashed
    // earlier or later.
    for r in refs {
        if let Some(item) = items
            .iter()
            .find(|i| i.id.to_string_lossy() == r.id && !claimed.contains(&r.id))
        {
            claimed.push(r.id.clone());
            restore.push(item.clone());
        }
    }

    // Older journals (and items trashed by another app) only know the path:
    // take the newest match, which is the one this entry deleted.
    let known: Vec<&str> = refs.iter().map(|r| r.path.as_str()).collect();
    for original in paths.iter().filter(|p| !known.contains(&p.as_str())) {
        let p = PathBuf::from(original);
        let (Some(parent), Some(name)) = (p.parent(), p.file_name()) else {
            continue;
        };
        let newest = items
            .iter()
            .filter(|i| i.original_parent == parent && i.name == name)
            .filter(|i| !claimed.contains(&i.id.to_string_lossy().to_string()))
            .max_by_key(|i| i.time_deleted);
        if let Some(item) = newest {
            claimed.push(item.id.to_string_lossy().to_string());
            restore.push(item.clone());
        }
    }

    if restore.is_empty() {
        return Err("Those items are no longer in the Trash.".to_string());
    }
    let n = restore.len();
    trash::os_limited::restore_all(restore)
        .map_err(|e| format!("Could not restore from the Trash: {}", e))?;
    Ok(n)
}

/// Undo the most recent operation. Returns the label of what was undone.
pub fn undo_last() -> Result<String, String> {
    let _guard = LOCK.lock();
    SUPPRESS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let outcome = undo_entry();
    SUPPRESS.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
    outcome
}

/// Re-apply the operation that was last undone. Returns its label.
pub fn redo_last() -> Result<String, String> {
    let _guard = LOCK.lock();
    SUPPRESS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let outcome = redo_entry();
    SUPPRESS.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
    outcome
}

/// What a Ctrl+Shift+Z would re-apply, if anything.
pub fn redo_peek() -> Option<UndoEntry> {
    read_stack(redo_path()).last().cloned()
}

/// Copy a file or a whole tree, used to replay a copy.
fn copy_any(from: &Path, to: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(from).map_err(|e| format!("{}: {}", from.display(), e))?;
    if meta.is_dir() {
        fs::create_dir_all(to).map_err(|e| format!("{}: {}", to.display(), e))?;
        for item in fs::read_dir(from)
            .map_err(|e| format!("{}: {}", from.display(), e))?
            .flatten()
        {
            copy_any(&item.path(), &to.join(item.file_name()))?;
        }
        Ok(())
    } else {
        if let Some(parent) = to.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::copy(from, to).map(|_| ()).map_err(|e| format!("{}: {}", to.display(), e))
    }
}

/// Apply the operations again, in the order they originally happened.
fn redo_apply(op: &UndoOp) -> Result<(), String> {
    match op {
        UndoOp::Create { paths, repeat } => {
            let Some(kind) = repeat else {
                return Err("That step can’t be repeated.".to_string());
            };
            match kind {
                Repeat::Copy { pairs } => {
                    for (from, to) in pairs {
                        copy_any(Path::new(from), Path::new(to))?;
                    }
                }
                Repeat::EmptyDirs { paths } => {
                    for p in paths {
                        fs::create_dir_all(p).map_err(|e| format!("{}: {}", p, e))?;
                    }
                }
                Repeat::Extract { archive, dest } => {
                    crate::archive::extract(archive, dest)?;
                }
                Repeat::Compress { paths, dest } => {
                    crate::archive::compress(paths, dest)?;
                }
            }
            let _ = paths;
            Ok(())
        }
        UndoOp::Move { pairs } => {
            for (current, original) in pairs {
                if Path::new(current).exists() {
                    continue;
                }
                if let Some(parent) = Path::new(current).parent() {
                    let _ = fs::create_dir_all(parent);
                }
                fs::rename(original, current)
                    .map_err(|e| format!("Could not redo the move: {}", e))?;
            }
            Ok(())
        }
        UndoOp::Rename { pairs } => {
            for (current, original) in pairs {
                if Path::new(current).exists() || !Path::new(original).exists() {
                    continue;
                }
                fs::rename(original, current)
                    .map_err(|e| format!("Could not redo the rename: {}", e))?;
            }
            Ok(())
        }
        UndoOp::Trash { paths, .. } => {
            for p in paths {
                let path = Path::new(p);
                if path.exists() {
                    trash::delete(path)
                        .map_err(|e| format!("Could not redo: {}: {}", p, e))?;
                }
            }
            Ok(())
        }
    }
}

fn redo_entry() -> Result<String, String> {
    let mut redo = read_stack(redo_path());
    let Some(entry) = redo.pop() else {
        return Err("Nothing to redo.".to_string());
    };
    match redo_apply(&entry.op) {
        Ok(()) => {
            write_stack(redo_path(), &redo);
            // It is undoable again, so it belongs back on the undo stack.
            let mut entries = read();
            entries.push(entry.clone());
            write(&entries);
            Ok(entry.label)
        }
        Err(e) => {
            redo.push(entry);
            write_stack(redo_path(), &redo);
            Err(e)
        }
    }
}

/// Run `f` over every item in order, removing each one once it succeeds.
///
/// When an item fails the list keeps exactly what is still pending, so pushing
/// the entry back for a retry does not repeat work that already happened (the
/// second Ctrl+Z used to re-apply the pairs that had succeeded).
fn apply_each<T: Clone>(items: &mut Vec<T>, mut f: impl FnMut(&T) -> Result<(), String>) -> Result<(), String> {
    while let Some(first) = items.first().cloned() {
        f(&first)?;
        items.remove(0);
    }
    Ok(())
}

fn undo_entry() -> Result<String, String> {
    let mut entries = read();
    let Some(mut entry) = entries.pop() else {
        return Err("Nothing to undo.".to_string());
    };
    // The redo stack needs the operation as it was, so bookkeeping below trims
    // only this copy.
    let original = entry.clone();
    let result = match &mut entry.op {
        UndoOp::Create { paths, .. } => apply_each(paths, |p| remove_path(Path::new(p))),
        UndoOp::Move { pairs } => apply_each(pairs, |pair| {
            let (current, original) = pair;
            let from = Path::new(current);
            if !from.exists() {
                return Ok(());
            }
            if let Some(parent) = Path::new(original).parent() {
                let _ = fs::create_dir_all(parent);
            }
            fs::rename(from, original)
                .or_else(|_| {
                    crate::actions::copy_paths(&[current.clone()], &parent_of(original))
                        .map(|_| ())
                })
                .map_err(|e| format!("Could not undo the move: {}", e))
        }),
        UndoOp::Rename { pairs } => apply_each(pairs, |pair| {
            let (current, original) = pair;
            let from = Path::new(current);
            if from.exists() && !Path::new(original).exists() {
                fs::rename(from, original)
                    .map_err(|e| format!("Could not undo the rename: {}", e))?;
            }
            Ok(())
        }),
        UndoOp::Trash { paths, items } => restore_from_trash(paths, items).map(|_| ()),
    };

    match result {
        Ok(()) => {
            write(&entries);
            // Remember how to put it back, so Ctrl+Shift+Z can redo it.
            let mut redo = read_stack(redo_path());
            redo.push(original);
            if redo.len() > MAX_ENTRIES {
                let drop = redo.len() - MAX_ENTRIES;
                redo.drain(..drop);
            }
            write_stack(redo_path(), &redo);
            Ok(entry.label)
        }
        Err(e) => {
            // Keep whatever is still pending so the user can retry after fixing
            // the cause, without repeating the steps that already worked.
            let pending = match &entry.op {
                UndoOp::Create { paths, .. } => !paths.is_empty(),
                UndoOp::Move { pairs } => !pairs.is_empty(),
                UndoOp::Rename { pairs } => !pairs.is_empty(),
                UndoOp::Trash { paths, items } => !paths.is_empty() || !items.is_empty(),
            };
            if pending {
                entries.push(entry);
            }
            write(&entries);
            Err(e)
        }
    }
}

fn parent_of(path: &str) -> String {
    Path::new(path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn isolated(tag: &str) -> std::sync::MutexGuard<'static, ()> {
        crate::undo::isolate(tag)
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("finder-undo-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn undoes_creates_renames_and_moves() {
        let _iso = isolated("basic");
        clear();
        let dir = scratch("basic");
        let a = dir.join("a.txt");
        fs::write(&a, b"x").unwrap();

        // create -> undo removes it
        push("copy", UndoOp::Create { paths: vec![a.display().to_string()], repeat: None });
        assert_eq!(undo_last().unwrap(), "copy");
        assert!(!a.exists());

        // rename -> undo restores the old name
        let b = dir.join("b.txt");
        fs::write(&a, b"y").unwrap();
        fs::rename(&a, &b).unwrap();
        push("rename", UndoOp::Rename {
            pairs: vec![(b.display().to_string(), a.display().to_string())],
        });
        undo_last().unwrap();
        assert!(a.exists() && !b.exists());

        // move -> undo moves it back
        let sub = dir.join("sub");
        fs::create_dir_all(&sub).unwrap();
        let moved = sub.join("a.txt");
        fs::rename(&a, &moved).unwrap();
        push("move", UndoOp::Move {
            pairs: vec![(moved.display().to_string(), a.display().to_string())],
        });
        undo_last().unwrap();
        assert!(a.exists() && !moved.exists());
        let _ = fs::remove_dir_all(&dir);
        clear();
    }

    #[test]
    fn redo_replays_the_last_undo() {
        let _iso = isolated("redo");
        clear();
        let dir = scratch("redo");
        let a = dir.join("a.txt");
        fs::write(&a, b"x").unwrap();
        let copied = dir.join("a copy.txt");
        fs::copy(&a, &copied).unwrap();
        push(
            "copy",
            UndoOp::Create {
                paths: vec![copied.display().to_string()],
                repeat: Some(Repeat::Copy {
                    pairs: vec![(a.display().to_string(), copied.display().to_string())],
                }),
            },
        );

        assert_eq!(undo_last().unwrap(), "copy");
        assert!(!copied.exists(), "undo removes the copy");
        assert_eq!(redo_peek().unwrap().label, "copy");

        assert_eq!(redo_last().unwrap(), "copy");
        assert!(copied.exists(), "redo puts the copy back");
        assert_eq!(fs::read_to_string(&copied).unwrap(), "x");

        // It is undoable again, and redo is exhausted afterwards.
        assert_eq!(undo_last().unwrap(), "copy");
        assert!(!copied.exists());
        assert!(redo_peek().is_some());
        let _ = fs::remove_dir_all(&dir);
        clear();
    }

    #[test]
    fn a_new_action_clears_the_redo_stack() {
        let _iso = isolated("redo-clear");
        clear();
        let dir = scratch("redo-clear");
        let made = dir.join("folder");
        fs::create_dir_all(&made).unwrap();
        push(
            "mkdir",
            UndoOp::Create {
                paths: vec![made.display().to_string()],
                repeat: Some(Repeat::EmptyDirs {
                    paths: vec![made.display().to_string()],
                }),
            },
        );
        undo_last().unwrap();
        assert!(redo_peek().is_some());
        push(
            "other",
            UndoOp::Create { paths: vec!["/tmp/nope-redo".into()], repeat: None },
        );
        assert!(redo_peek().is_none(), "a new action invalidates redo");
        let _ = fs::remove_dir_all(&dir);
        clear();
    }

    #[test]
    fn redo_renames_and_moves_again() {
        let _iso = isolated("redo-rn");
        clear();
        let dir = scratch("redo-rn");
        let a = dir.join("a.txt");
        let b = dir.join("b.txt");
        fs::write(&a, b"1").unwrap();
        fs::rename(&a, &b).unwrap();
        push(
            "rename",
            UndoOp::Rename {
                pairs: vec![(b.display().to_string(), a.display().to_string())],
            },
        );
        undo_last().unwrap();
        assert!(a.exists() && !b.exists());
        redo_last().unwrap();
        assert!(b.exists() && !a.exists());
        let _ = fs::remove_dir_all(&dir);
        clear();
    }

    #[test]
    fn reports_empty_journal_and_keeps_order() {
        let _iso = isolated("order");
        clear();
        assert!(undo_last().is_err());
        push("first", UndoOp::Create { paths: vec!["/tmp/nope-1".into()], repeat: None });
        push("second", UndoOp::Create { paths: vec!["/tmp/nope-2".into()], repeat: None });
        assert_eq!(peek().unwrap().label, "second");
        assert_eq!(undo_last().unwrap(), "second");
        assert_eq!(peek().unwrap().label, "first");
        clear();
    }
}
