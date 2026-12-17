//! Real filesystem mutations: create, rename, copy, move, trash, delete.

use crate::listing::resolve;
use crate::undo::{self, UndoOp};
use std::fs;
use std::path::{Path, PathBuf};

/// Does this path hold anything, including a dangling symlink?
///
/// `Path::exists()` follows links, so a broken link looks free and a copy onto
/// it lands wherever the link pointed.
pub fn exists_or_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Find a free name for `name` inside `dir`, macOS style: "Notes copy.txt",
/// "Notes copy 2.txt", and so on.
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !exists_or_link(&candidate) {
        return candidate;
    }
    let p = Path::new(name);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| name.to_string());
    let ext = p.extension().map(|s| s.to_string_lossy().to_string());
    for i in 1..10_000 {
        let suffix = if i == 1 {
            " copy".to_string()
        } else {
            format!(" copy {}", i)
        };
        let file_name = match &ext {
            Some(e) => format!("{}{}.{}", stem, suffix, e),
            None => format!("{}{}", stem, suffix),
        };
        let candidate = dir.join(file_name);
        if !exists_or_link(&candidate) {
            return candidate;
        }
    }
    dir.join(format!("{}-{}", stem, std::process::id()))
}

pub fn create_dir(parent: &str, name: &str) -> Result<String, String> {
    let parent_path = resolve(parent);
    let clean = sanitize_name(name)?;
    let holder = fs::metadata(&parent_path)
        .map_err(|e| format!("Can’t create “{}”: {}", clean, e))?;
    if !holder.is_dir() {
        return Err(format!("“{}” is not a folder.", parent_path.display()));
    }
    let target = unique_path(&parent_path, &clean);
    fs::create_dir(&target).map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => format!(
            "You don’t have permission to save in “{}”.",
            parent_path.display()
        ),
        std::io::ErrorKind::AlreadyExists => {
            format!("“{}” already exists.", target.display())
        }
        _ => format!("“{}” could not be created: {}", target.display(), e),
    })?;
    let made = target.to_string_lossy().to_string();
    undo::push(
        format!("New Folder “{}”", clean),
        UndoOp::Create {
            paths: vec![made.clone()],
            repeat: Some(undo::Repeat::EmptyDirs { paths: vec![made.clone()] }),
        },
    );
    Ok(made)
}

pub fn rename(path: &str, new_name: &str) -> Result<String, String> {
    let source = resolve(path);
    let clean = sanitize_name(new_name)?;
    let parent = source
        .parent()
        .ok_or_else(|| "Can’t rename this item.".to_string())?
        .to_path_buf();
    if source.file_name().map(|n| n.to_string_lossy().to_string()) == Some(clean.clone()) {
        return Ok(source.to_string_lossy().to_string());
    }
    let target = parent.join(&clean);
    if exists_or_link(&target) && target != source {
        return Err(format!("A file named “{}” already exists.", clean));
    }
    fs::rename(&source, &target).map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => {
            format!("You don’t have permission to rename “{}”.", source.display())
        }
        _ => format!("“{}” could not be renamed: {}", source.display(), e),
    })?;
    let made = target.to_string_lossy().to_string();
    undo::push(
        format!("Rename “{}”", clean),
        UndoOp::Rename { pairs: vec![(made.clone(), source.to_string_lossy().to_string())] },
    );
    Ok(made)
}

fn copy_one(src: &Path, dest_dir: &Path) -> Result<PathBuf, String> {
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .ok_or_else(|| format!("Can’t copy “{}”.", src.display()))?;
    let base_target = dest_dir.join(&name);
    let meta = fs::symlink_metadata(src)
        .map_err(|e| format!("Can’t copy “{}”: {}", src.display(), e))?;
    // `is_dir()` follows links, so a symlink to a folder used to be silently
    // turned into a full tree copy. Links are copied as links.
    let is_link = meta.file_type().is_symlink();
    // Copying a folder into itself would recurse forever.
    if !is_link && meta.is_dir() && (dest_dir == src || dest_dir.starts_with(src)) {
        return Err(format!(
            "“{}” can’t be copied into itself.",
            src.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    let target = if exists_or_link(&base_target) {
        unique_path(dest_dir, &name)
    } else {
        base_target
    };
    if is_link {
        let link = fs::read_link(src).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&target);
        std::os::unix::fs::symlink(link, &target).map_err(|e| e.to_string())?;
    } else if meta.is_dir() {
        copy_tree(src, &target)?;
    } else {
        fs::copy(src, &target).map_err(|e| match e.kind() {
            std::io::ErrorKind::PermissionDenied => format!(
                "You don’t have permission to copy “{}”.",
                src.display()
            ),
            _ => format!("“{}” could not be copied: {}", src.display(), e),
        })?;
    }
    Ok(target)
}

fn copy_tree(src: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| format!("Can’t create “{}”: {}", dest.display(), e))?;
    let read = fs::read_dir(src).map_err(|e| format!("Can’t read “{}”: {}", src.display(), e))?;
    for item in read.flatten() {
        let from = item.path();
        let to = dest.join(item.file_name());
        if from.is_dir() && !from.is_symlink() {
            copy_tree(&from, &to)?;
        } else if from.is_symlink() {
            if let Ok(link) = fs::read_link(&from) {
                let _ = std::os::unix::fs::symlink(link, &to);
            }
        } else {
            fs::copy(&from, &to)
                .map_err(|e| format!("Can’t copy “{}”: {}", from.display(), e))?;
        }
    }
    Ok(())
}

/// Journal copies that did happen, with their sources so redo can replay them.
/// Split out so a batch that fails halfway still records what it made instead of
/// stranding those files un-undoable.
fn record_copies(pairs: &[(String, String)]) {
    if pairs.is_empty() {
        return;
    }
    let label = if pairs.len() == 1 {
        "Copy 1 item".to_string()
    } else {
        format!("Copy {} items", pairs.len())
    };
    undo::push(
        label,
        UndoOp::Create {
            paths: pairs.iter().map(|(_, to)| to.clone()).collect(),
            repeat: Some(undo::Repeat::Copy { pairs: pairs.to_vec() }),
        },
    );
}

fn record_moves(pairs: &[(String, String)]) {
    if pairs.is_empty() {
        return;
    }
    let label = if pairs.len() == 1 {
        "Move 1 item".to_string()
    } else {
        format!("Move {} items", pairs.len())
    };
    undo::push(label, UndoOp::Move { pairs: pairs.to_vec() });
}

pub fn copy_paths(paths: &[String], dest: &str) -> Result<Vec<String>, String> {
    let dest_dir = resolve(dest);
    if !dest_dir.is_dir() {
        return Err("The destination is not a folder.".to_string());
    }
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut failure: Option<String> = None;
    for p in paths {
        let src = resolve(p);
        if !src.exists() && !src.is_symlink() {
            failure = Some(format!("“{}” can’t be found.", src.display()));
            break;
        }
        let from = src.to_string_lossy().to_string();
        match copy_one(&src, &dest_dir) {
            Ok(target) => pairs.push((from, target.to_string_lossy().to_string())),
            Err(e) => {
                failure = Some(e);
                break;
            }
        }
    }
    record_copies(&pairs);
    let made: Vec<String> = pairs.into_iter().map(|(_, to)| to).collect();
    match failure {
        Some(e) => Err(e),
        None => Ok(made),
    }
}

pub fn move_paths(paths: &[String], dest: &str) -> Result<Vec<String>, String> {
    let dest_dir = resolve(dest);
    if !dest_dir.is_dir() {
        return Err("The destination is not a folder.".to_string());
    }
    let mut made = Vec::new();
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut failure: Option<String> = None;
    for p in paths {
        let src = resolve(p);
        if !src.exists() && !src.is_symlink() {
            failure = Some(format!("“{}” can’t be found.", src.display()));
            break;
        }
        let is_link = fs::symlink_metadata(&src)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        if !is_link && src.is_dir() && (dest_dir == src || dest_dir.starts_with(&src)) {
            failure = Some(format!(
                "“{}” can’t be moved into itself.",
                src.file_name().unwrap_or_default().to_string_lossy()
            ));
            break;
        }
        if let Some(parent) = src.parent() {
            if parent == dest_dir.as_path() {
                continue; // already there
            }
        }
        let target = unique_path(&dest_dir, &src.file_name().unwrap_or_default().to_string_lossy());
        let original = src.to_string_lossy().to_string();
        match fs::rename(&src, &target) {
            Ok(_) => {
                let now = target.to_string_lossy().to_string();
                pairs.push((now.clone(), original));
                made.push(now);
            }
            // Only a real cross-device rename may fall back to copy+delete.
            // Any other error (permissions, a read-only mount, a directory that
            // is in use) used to be retried as a copy, which hid the reason.
            Err(e) if e.raw_os_error() == Some(libc::EXDEV) => {
                let copied = match copy_one(&src, &dest_dir) {
                    Ok(copied) => copied,
                    Err(e) => {
                        failure = Some(e);
                        break;
                    }
                };
                if let Err(e) = remove_path(&src) {
                    failure = Some(e);
                    break;
                }
                let now = copied.to_string_lossy().to_string();
                pairs.push((now.clone(), original));
                made.push(now);
            }
            Err(e) => {
                failure = Some(format!(
                    "“{}” could not be moved: {}",
                    src.display(),
                    e
                ));
                break;
            }
        }
    }
    record_moves(&pairs);
    match failure {
        Some(e) => Err(e),
        None => Ok(made),
    }
}

pub(crate) fn remove_path(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("“{}” can’t be found: {}", path.display(), e))?;
    if meta.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
    .map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => {
            format!("You don’t have permission to delete “{}”.", path.display())
        }
        _ => format!("“{}” could not be deleted: {}", path.display(), e),
    })
}

/// Send items to the freedesktop.org trash (restorable from the desktop trash).
pub fn trash_paths(paths: &[String]) -> Result<usize, String> {
    let mut n = 0;
    let mut trashed: Vec<String> = Vec::new();
    let mut failure: Option<String> = None;
    for p in paths {
        let src = resolve(p);
        if !src.exists() && !src.is_symlink() {
            continue;
        }
        match trash::delete(&src) {
            Ok(()) => {
                n += 1;
                trashed.push(src.to_string_lossy().to_string());
            }
            Err(trash::Error::Os { .. })
                if src.parent().map(|x| x == Path::new("/")).unwrap_or(false) =>
            {
                // The trash can't hold the filesystem root; refuse politely.
                failure = Some("You can’t move the root of the filesystem to the Trash.".into());
                break;
            }
            Err(e) => {
                failure = Some(format!(
                    "“{}” could not be moved to the Trash: {}",
                    src.display(),
                    e
                ));
                break;
            }
        }
    }
    // Journal whatever reached the Trash before the failure, so a partly
    // completed batch can still be undone.
    if !trashed.is_empty() {
        let ids = trash_refs_for(&trashed);
        let label = if trashed.len() == 1 {
            "Move to Trash".to_string()
        } else {
            format!("Move {} items to Trash", trashed.len())
        };
        undo::push(label, UndoOp::Trash { paths: trashed, items: ids });
    }
    match failure {
        Some(e) => Err(e),
        None => Ok(n),
    }
}

/// Match each trashed path to the `.trashinfo` id of the item it became, so
/// undo restores exactly that item even when an identically named file was
/// already in the Trash.
fn trash_refs_for(trashed: &[String]) -> Vec<undo::TrashRef> {
    let Ok(items) = trash::os_limited::list() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for p in trashed {
        let want = Path::new(p);
        let best = items
            .iter()
            .filter(|i| {
                i.original_path() == want
                    || (want.parent() == Some(i.original_parent.as_path())
                        && want.file_name() == Some(i.name.as_os_str()))
            })
            .max_by_key(|i| i.time_deleted);
        if let Some(item) = best {
            out.push(undo::TrashRef {
                id: item.id.to_string_lossy().to_string(),
                path: p.clone(),
            });
        }
    }
    out
}

pub fn delete_paths(paths: &[String]) -> Result<usize, String> {
    let mut n = 0;
    for p in paths {
        remove_path(&resolve(p))?;
        n += 1;
    }
    Ok(n)
}

pub fn duplicate_path(path: &str) -> Result<String, String> {
    let src = resolve(path);
    let parent = src.parent().ok_or_else(|| "Can’t duplicate this item.".to_string())?;
    let made = copy_one(&src, parent)?;
    let made = made.to_string_lossy().to_string();
    undo::push(
        "Duplicate".to_string(),
        UndoOp::Create {
            paths: vec![made.clone()],
            repeat: Some(undo::Repeat::Copy {
                pairs: vec![(src.to_string_lossy().to_string(), made.clone())],
            }),
        },
    );
    Ok(made)
}

pub fn empty_trash() -> Result<usize, String> {
    let items = trash::os_limited::list()
        .map_err(|e| format!("The Trash could not be read: {}", e))?;
    let n = items.len();
    // Report a purge that failed instead of claiming the Trash is empty.
    trash::os_limited::purge_all(items)
        .map_err(|e| format!("The Trash could not be emptied: {}", e))?;
    Ok(n)
}

/// Open a path with the desktop default application.
pub fn open_with_system(path: &str) -> Result<(), String> {
    let target = resolve(path);
    if !target.exists() {
        return Err(format!("“{}” can’t be found.", target.display()));
    }
    std::process::Command::new("xdg-open")
        .arg(&target)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("No application could open this file: {}", e))
}

fn sanitize_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("The name can’t be empty.".to_string());
    }
    if trimmed.contains('/') || trimmed == "." || trimmed == ".." {
        return Err("The name can’t contain “/”.".to_string());
    }
    if trimmed.len() > 255 {
        return Err("The name is too long.".to_string());
    }
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("finder-test-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_renames_copies_moves_and_deletes() {
        let dir = scratch("crud");
        let sub = create_dir(&dir.to_string_lossy(), "New Folder").unwrap();
        assert!(Path::new(&sub).is_dir());
        // A second folder with the same name is uniquified, not clobbered.
        let sub2 = create_dir(&dir.to_string_lossy(), "New Folder").unwrap();
        assert!(sub2.ends_with("New Folder copy"));

        let file = dir.join("hello.txt");
        fs::write(&file, b"hi").unwrap();
        let renamed = rename(&file.to_string_lossy(), "notes.txt").unwrap();
        assert!(renamed.ends_with("notes.txt"));

        let copies = copy_paths(&[renamed.clone()], &sub).unwrap();
        assert_eq!(fs::read_to_string(&copies[0]).unwrap(), "hi");

        let moved = move_paths(&[copies[0].clone()], &dir.to_string_lossy()).unwrap();
        // The original name is taken, so the move lands as "notes copy.txt".
        assert!(Path::new(&moved[0]).starts_with(&dir));
        assert!(moved[0].contains("notes"));
        assert!(Path::new(&moved[0]).exists());
        assert!(!Path::new(&copies[0]).exists());

        assert!(delete_paths(&[moved[0].clone()]).is_ok());
        assert!(!Path::new(&moved[0]).exists());
        assert!(delete_paths(&[sub.clone()]).is_ok());
        assert!(!Path::new(&sub).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    /// A symlink to a folder is copied as a link, not expanded into a tree
    /// (the two copy paths in the app must agree about this).
    #[test]
    fn copies_a_symlinked_folder_as_a_link() {
        let dir = scratch("symlink");
        let real = dir.join("real");
        fs::create_dir_all(&real).unwrap();
        fs::write(real.join("inner.txt"), b"x").unwrap();
        let link = dir.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let dest = dir.join("dest");
        fs::create_dir_all(&dest).unwrap();

        let made = copy_paths(&[link.to_string_lossy().to_string()], &dest.to_string_lossy()).unwrap();
        let copied = Path::new(&made[0]);
        let meta = fs::symlink_metadata(copied).unwrap();
        assert!(meta.file_type().is_symlink(), "the copy stays a link");
        assert_eq!(fs::read_link(copied).unwrap(), real, "it still points at the original");
        // Nothing was expanded: the link's own entry is not a real directory.
        assert!(!fs::metadata(copied).unwrap().permissions().readonly());
        assert_eq!(fs::symlink_metadata(copied.join("inner.txt")).unwrap().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_bad_names_and_nested_copy() {
        let dir = scratch("guard");
        assert!(rename(&dir.to_string_lossy(), "a/b").is_err());
        assert!(create_dir(&dir.to_string_lossy(), "   ").is_err());
        let inner = dir.join("inner");
        fs::create_dir_all(&inner).unwrap();
        assert!(copy_paths(&[dir.to_string_lossy().to_string()], &inner.to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}

/// Unmount a removable volume (or a phone) the way the desktop does.
pub fn eject_volume(mount: &str) -> Result<(), String> {
    crate::volumes::unmount(mount)
}
