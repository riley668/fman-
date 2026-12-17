//! Compress and extract: zip, tar, tar.gz / tgz.

use crate::listing::resolve;
use crate::undo::{self, UndoOp};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

pub const FORMATS: [&str; 3] = ["zip", "tar.gz", "tar"];

fn extension_for(format: &str) -> &'static str {
    match format {
        "zip" => "zip",
        "tar" => "tar",
        _ => "tar.gz",
    }
}

/// Compress `paths` into `dest` (a file path). Returns the archive path.
pub fn compress(paths: &[String], dest: &str) -> Result<String, String> {
    let target = resolve(dest);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {}", parent.display(), e))?;
    }
    let format = if target
        .to_string_lossy()
        .ends_with(".tar.gz")
        || target.to_string_lossy().ends_with(".tgz")
    {
        "tar.gz"
    } else if target.to_string_lossy().ends_with(".tar") {
        "tar"
    } else {
        "zip"
    };

    let sources: Vec<PathBuf> = paths.iter().map(|p| resolve(p)).collect();
    if sources.is_empty() {
        return Err("Nothing to compress.".to_string());
    }

    match format {
        "zip" => {
            let file = File::create(&target).map_err(|e| format!("{}: {}", target.display(), e))?;
            let mut zip = zip::ZipWriter::new(BufWriter::new(file));
            let options: zip::write::FileOptions<'_, ()> =
                zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            for src in &sources {
                add_zip_entry(&mut zip, src, src.file_name().map(|n| PathBuf::from(n)), options)?;
            }
            zip.finish().map_err(|e| e.to_string())?;
        }
        _ => {
            let file = File::create(&target).map_err(|e| format!("{}: {}", target.display(), e))?;
            if format == "tar.gz" {
                let enc = flate2::write::GzEncoder::new(file, flate2::Compression::default());
                let mut tar = tar::Builder::new(BufWriter::new(enc));
                for src in &sources {
                    append_tar(&mut tar, src)?;
                }
                tar.finish().map_err(|e| e.to_string())?;
            } else {
                let mut tar = tar::Builder::new(BufWriter::new(file));
                for src in &sources {
                    append_tar(&mut tar, src)?;
                }
                tar.finish().map_err(|e| e.to_string())?;
            }
        }
    }

    let made = target.to_string_lossy().to_string();
    undo::push(
        format!("Compress to “{}”", target.file_name().unwrap_or_default().to_string_lossy()),
        UndoOp::Create {
            paths: vec![made.clone()],
            repeat: Some(undo::Repeat::Compress {
                paths: paths.to_vec(),
                dest: dest.to_string(),
            }),
        },
    );
    Ok(made)
}

fn add_zip_entry<W: Write + std::io::Seek>(
    zip: &mut zip::ZipWriter<W>,
    src: &Path,
    relative: Option<PathBuf>,
    options: zip::write::FileOptions<'_, ()>,
) -> Result<(), String> {
    let Some(rel) = relative else { return Ok(()) };
    let name = rel.to_string_lossy().replace('\\', "/");
    let meta = fs::symlink_metadata(src).map_err(|e| format!("{}: {}", src.display(), e))?;
    if meta.is_dir() {
        if !name.is_empty() {
            zip.add_directory(format!("{}/", name), options)
                .map_err(|e| e.to_string())?;
        }
        let mut entries: Vec<_> = fs::read_dir(src)
            .map_err(|e| format!("{}: {}", src.display(), e))?
            .flatten()
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            add_zip_entry(zip, &entry.path(), Some(rel.join(entry.file_name())), options)?;
        }
    } else {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        let mut f = File::open(src).map_err(|e| format!("{}: {}", src.display(), e))?;
        let mut buf = [0u8; 128 * 1024];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            zip.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn append_tar<W: Write>(tar: &mut tar::Builder<W>, src: &Path) -> Result<(), String> {
    let name = src
        .file_name()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("archive"));
    let meta = fs::symlink_metadata(src).map_err(|e| format!("{}: {}", src.display(), e))?;
    if meta.is_dir() {
        tar.append_dir_all(&name, src)
            .map_err(|e| format!("{}: {}", src.display(), e))?;
    } else {
        let mut f = File::open(src).map_err(|e| format!("{}: {}", src.display(), e))?;
        tar.append_file(&name, &mut f)
            .map_err(|e| format!("{}: {}", src.display(), e))?;
    }
    Ok(())
}

fn safe_join(dest: &Path, member: &Path) -> Option<PathBuf> {
    let joined = dest.join(member);
    // Refuse zip-slip: nothing may escape the destination directory.
    if joined.starts_with(dest) {
        Some(joined)
    } else {
        None
    }
}

/// Extract `archive` into `dest_dir`. Returns the items that appeared.
pub fn extract(archive: &str, dest_dir: &str) -> Result<Vec<String>, String> {
    let src = resolve(archive);
    let dest = resolve(dest_dir);
    fs::create_dir_all(&dest).map_err(|e| format!("{}: {}", dest.display(), e))?;
    let name = src
        .to_string_lossy()
        .to_lowercase()
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_string();

    let before: Vec<String> = fs::read_dir(&dest)
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();

    if name.ends_with(".zip") {
        let file = File::open(&src).map_err(|e| format!("{}: {}", src.display(), e))?;
        let mut zip = zip::ZipArchive::new(BufReader::new(file)).map_err(|e| e.to_string())?;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
            let Some(rel) = entry.enclosed_name() else { continue };
            let Some(out) = safe_join(&dest, &rel) else { continue };
            if entry.is_dir() {
                let _ = fs::create_dir_all(&out);
            } else {
                if let Some(parent) = out.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let mut f = File::create(&out).map_err(|e| format!("{}: {}", out.display(), e))?;
                std::io::copy(&mut entry, &mut f).map_err(|e| e.to_string())?;
            }
        }
    } else if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        let file = File::open(&src).map_err(|e| format!("{}: {}", src.display(), e))?;
        let dec = flate2::read::GzDecoder::new(BufReader::new(file));
        let mut tar = tar::Archive::new(dec);
        tar.unpack(&dest).map_err(|e| e.to_string())?;
    } else if name.ends_with(".tar") {
        let file = File::open(&src).map_err(|e| format!("{}: {}", src.display(), e))?;
        let mut tar = tar::Archive::new(BufReader::new(file));
        tar.unpack(&dest).map_err(|e| e.to_string())?;
    } else {
        return Err(format!(
            "“{}” isn’t an archive this app can open (zip, tar, tar.gz).",
            src.file_name().unwrap_or_default().to_string_lossy()
        ));
    }

    let after: Vec<String> = fs::read_dir(&dest)
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();
    let created: Vec<String> = after
        .into_iter()
        .filter(|n| !before.contains(n))
        .map(|n| dest.join(n).to_string_lossy().to_string())
        .collect();

    undo::push(
        format!("Extract “{}”", src.file_name().unwrap_or_default().to_string_lossy()),
        UndoOp::Create {
            paths: created.clone(),
            repeat: Some(undo::Repeat::Extract {
                archive: archive.to_string(),
                dest: dest_dir.to_string(),
            }),
        },
    );
    Ok(created)
}

/// A sensible default archive name for a selection: "docs" or "3 items".
pub fn suggest_name(paths: &[String]) -> String {
    match paths.len() {
        0 => "Archive".to_string(),
        1 => {
            let p = resolve(&paths[0]);
            p.file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Archive".to_string())
        }
        n => format!("{} items", n),
    }
}

pub fn format_for_path(path: &str) -> &'static str {
    for f in FORMATS {
        if path.ends_with(extension_for(f)) {
            return f;
        }
    }
    "zip"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn isolated(tag: &str) -> std::sync::MutexGuard<'static, ()> {
        crate::undo::isolate(tag)
    }

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("finder-arc-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn zip_round_trip() {
        let _iso = isolated("zipr");
        undo::clear();
        let dir = scratch("zip");
        let src = dir.join("folder");
        fs::create_dir_all(src.join("nested")).unwrap();
        fs::write(src.join("a.txt"), b"alpha").unwrap();
        fs::write(src.join("nested/b.txt"), b"beta").unwrap();

        let archive = dir.join("out.zip");
        let made = compress(&[src.to_string_lossy().to_string()], &archive.to_string_lossy()).unwrap();
        assert!(Path::new(&made).exists());
        assert!(fs::metadata(&made).unwrap().len() > 0);

        let out = dir.join("unpacked");
        let created = extract(&made, &out.to_string_lossy()).unwrap();
        assert!(!created.is_empty());
        assert_eq!(fs::read_to_string(out.join("folder/a.txt")).unwrap(), "alpha");
        assert_eq!(fs::read_to_string(out.join("folder/nested/b.txt")).unwrap(), "beta");

        // The archive itself is undoable.
        let entry = undo::peek().unwrap();
        assert!(matches!(entry.op, UndoOp::Create { .. }));
        let _ = fs::remove_dir_all(&dir);
        undo::clear();
    }

    #[test]
    fn tar_gz_round_trip() {
        let _iso = isolated("tgzr");
        undo::clear();
        let dir = scratch("tgz");
        let file = dir.join("note.txt");
        fs::write(&file, b"tarred").unwrap();
        let archive = dir.join("out.tar.gz");
        compress(&[file.to_string_lossy().to_string()], &archive.to_string_lossy()).unwrap();
        let out = dir.join("x");
        extract(&archive.to_string_lossy(), &out.to_string_lossy()).unwrap();
        assert_eq!(fs::read_to_string(out.join("note.txt")).unwrap(), "tarred");
        let _ = fs::remove_dir_all(&dir);
        undo::clear();
    }

    #[test]
    fn rejects_unknown_archives() {
        let _iso = isolated("badr");
        let dir = scratch("bad");
        let f = dir.join("thing.bin");
        fs::write(&f, b"not an archive").unwrap();
        let out = dir.join("o");
        assert!(extract(&f.to_string_lossy(), &out.to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
