//! finder-core — every filesystem operation the Finder UI needs, in Rust.
//!
//! The same functions back the Tauri commands (`src-tauri/src/main.rs`) and the
//! browser dev server (`src/bin/finder-devserver.rs`), so what you see in the
//! browser and what runs in the desktop window is literally the same code.

pub mod actions;
pub mod apps;
pub mod archive;
pub mod clipboard;
pub mod rename;
pub mod bootstrap;
pub mod listing;
pub mod model;
pub mod preview;
pub mod store;
pub mod thumbs;
pub mod transfer;
pub mod trashbin;
pub mod undo;
pub mod volumes;

pub use listing::{entry_of, home_dir, list_dir, resolve, search};
pub use model::{Entry, DirListing, InfoReport, RecentFile, TagStore, Volume};

/// "1.4 MB" style size for messages.
pub fn format_size(bytes: u64) -> String {
    const UNITS: [&str; 6] = ["bytes", "KB", "MB", "GB", "TB", "PB"];
    if bytes < 1000 {
        return format!("{} bytes", bytes);
    }
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    if value >= 100.0 {
        format!("{:.0} {}", value, UNITS[unit])
    } else if value >= 10.0 {
        format!("{:.1} {}", value, UNITS[unit])
    } else {
        format!("{:.2} {}", value, UNITS[unit])
    }
}
