//! Guards the exact function names and signatures the Tauri commands and the
//! dev server call, so the shell cannot drift away from the core.

use finder_core::{actions, bootstrap, listing, preview, store, volumes};

#[test]
fn everything_the_shell_calls_still_exists() {
    let home = listing::home_dir();

    // Reading
    let listing: finder_core::DirListing = listing::list_dir(&home).expect("home lists");
    assert_eq!(listing.path, home);
    let _search: Vec<finder_core::Entry> = listing::search(&home, "a", 10).unwrap();
    let _entries: Vec<finder_core::Entry> = listing.entries;

    // Info & previews
    let info: finder_core::InfoReport = preview::info(&home, vec!["blue".into()]).unwrap();
    assert!(info.is_dir);
    let _text = preview::read_text("/etc/hostname", 64).unwrap_or_default();
    let _payload = preview::payload("/etc/hostname").unwrap();
    let _dump = preview::hexdump(&[0u8, 1, 2, 3]);
    assert!(preview::is_dir(&home));

    // Volumes, tags, recent
    assert!(!volumes::volumes().is_empty());
    let _tags = store::all_tags();
    let _recent: Vec<finder_core::RecentFile> = store::recent_files(5);
    assert_eq!(bootstrap::bootstrap("test")["mode"], "test");

    // Mutations (in a scratch folder so nothing of the user's is touched)
    let dir = std::env::temp_dir().join(format!("finder-api-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let made: String = actions::create_dir(&dir.to_string_lossy(), "x").unwrap();
    std::fs::write(dir.join("a.txt"), b"hi").unwrap();
    let renamed: String = actions::rename(&dir.join("a.txt").to_string_lossy(), "b.txt").unwrap();
    assert!(renamed.ends_with("b.txt"));
    let _copied: Vec<String> = actions::copy_paths(&[renamed.clone()], &made).unwrap();
    let _moved: Vec<String> =
        actions::move_paths(&[renamed.clone()], &dir.to_string_lossy()).unwrap();
    let dup: String = actions::duplicate_path(&made).unwrap();
    assert!(std::path::Path::new(&dup).exists());
    assert!(actions::open_with_system("/nonexistent-should-fail").is_err());
    let _ = actions::eject_volume(&home);
    let _ = std::fs::remove_dir_all(&dir);
}
