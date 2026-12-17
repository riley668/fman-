//! Mounted volumes, removable media and phones, plus mounting/unmounting.
//!
//! Sources, in order:
//!   1. `/proc/self/mounts` — everything already mounted.
//!   2. `lsblk -J`          — USB sticks / SD cards that are plugged in but not mounted.
//!   3. `gio mount -li`     — phones and cameras exposed through GVfs (MTP/PTP).
//!
//! Mounting goes through `udisksctl` (udisks2 uses polkit, so it works without
//! root) or `gio mount` for GVfs URIs. Nothing here needs a daemon of its own.

use crate::model::Volume;
use crate::listing::home_dir;
use serde_json::Value;
use std::collections::HashSet;
use std::ffi::CString;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// `gio mount -li` costs about half a second (GVfs starts its daemons), which is
/// half the app's start-up time. So phones are served from this cache, which a
/// worker thread fills; nothing on the UI thread ever waits for GVfs.
const PHONE_TTL: Duration = Duration::from_secs(15);

struct PhoneCache {
    at: Option<Instant>,
    items: Vec<Volume>,
    refreshing: bool,
}

static PHONE_CACHE: Mutex<PhoneCache> = Mutex::new(PhoneCache {
    at: None,
    items: Vec::new(),
    refreshing: false,
});

const REAL_FS: [&str; 21] = [
    "ext2", "ext3", "ext4", "btrfs", "xfs", "f2fs", "zfs", "jfs", "reiserfs", "vfat", "exfat",
    "ntfs", "ntfs3", "fuseblk", "hfs", "hfsplus", "iso9660", "udf", "cifs", "nfs", "nfs4",
];

fn statvfs(path: &Path) -> (u64, u64) {
    let Ok(c) = CString::new(path.to_string_lossy().as_bytes()) else {
        return (0, 0);
    };
    unsafe {
        let mut buf: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(c.as_ptr(), &mut buf) == 0 {
            let frag = buf.f_frsize as u64;
            (buf.f_blocks as u64 * frag, buf.f_bavail as u64 * frag)
        } else {
            (0, 0)
        }
    }
}

fn run(cmd: &str, args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new(cmd)
        .args(args)
        .output()
        .map_err(|e| format!("{} is not available: {}", cmd, e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        Ok(stdout)
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { format!("{} failed", cmd) } else { err })
    }
}

fn unescape_mount(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 4], 8) {
                out.push(v);
                i += 4;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn pretty_name(mount: &str) -> String {
    if mount == "/" {
        return "Macintosh HD".to_string();
    }
    Path::new(mount)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| mount.to_string())
}

fn skip_mount(mount: &str, home: &str) -> bool {
    const DENY: [&str; 7] = ["/boot", "/var", "/usr", "/tmp", "/sys", "/proc", "/dev"];
    if mount != "/" && DENY.iter().any(|p| mount == *p || mount.starts_with(&format!("{}/", p))) {
        return true;
    }
    if mount.starts_with("/run")
        && !mount.starts_with("/run/media")
        && !mount.starts_with("/run/user")
    {
        return true;
    }
    // /home on its own partition is noise in a file browser.
    if !home.is_empty() && mount != "/" && mount != home && home.starts_with(&format!("{}/", mount)) {
        return true;
    }
    false
}

/* ------------------------------------------------------------ lsblk parsing */

/// `lsblk -J -o NAME,PATH,TYPE,RM,HOTPLUG,TRAN,FSTYPE,LABEL,MOUNTPOINT,SIZE`
pub fn parse_lsblk(json: &str) -> Vec<Volume> {
    let mut out = Vec::new();
    let Ok(doc) = serde_json::from_str::<Value>(json) else {
        return out;
    };
    let Some(devices) = doc.get("blockdevices").and_then(|d| d.as_array()) else {
        return out;
    };
    for dev in devices {
        walk_lsblk(dev, false, &mut out);
    }
    out
}

fn walk_lsblk(node: &Value, parent_removable: bool, out: &mut Vec<Volume>) {
    let flag = |k: &str| node.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
    let text = |k: &str| {
        node.get(k)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
    };
    let removable = flag("rm") || flag("hotplug") || parent_removable;
    let transport = text("tran");
    let is_usb = transport.as_deref() == Some("usb");
    let fstype = text("fstype").unwrap_or_default();
    let mountpoint = text("mountpoint").filter(|m| m.starts_with('/'));
    let is_container = text("type").as_deref() == Some("disk");
    let has_fs = REAL_FS.contains(&fstype.as_str());

    if (removable || is_usb) && has_fs && !is_container {
        let path = text("path").unwrap_or_default();
        let label = text("label").unwrap_or_else(|| {
            Path::new(&path)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone())
        });
        let (total, free) = mountpoint
            .as_deref()
            .map(|m| statvfs(Path::new(m)))
            .unwrap_or((0, 0));
        out.push(Volume {
            id: path.clone(),
            name: label,
            path: mountpoint.clone().unwrap_or_default(),
            kind: if is_usb { "external" } else { "volume" }.to_string(),
            total,
            free,
            removable: true,
            mounted: mountpoint.is_some(),
            device: Some(path),
            fs_type: Some(fstype),
            transport,
        });
    }

    if let Some(kids) = node.get("children").and_then(|c| c.as_array()) {
        for kid in kids {
            walk_lsblk(kid, removable || is_usb, out);
        }
    }
}

/* ------------------------------------------------------------- gvfs parsing */

#[derive(Debug, Clone, PartialEq)]
pub struct GvfsEntry {
    pub name: String,
    pub uri: String,
    pub mounted: bool,
    pub activation_root: Option<String>,
}

/// `gio mount -li` output: `Mount(n): name -> uri` when mounted, and
/// `Volume(n): name` blocks carrying an `activation_root:` when not.
pub fn parse_gio_mounts(text: &str) -> Vec<GvfsEntry> {
    let mut out: Vec<GvfsEntry> = Vec::new();
    let mut current: Option<GvfsEntry> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Mount(") {
            if let Some(done) = current.take() {
                out.push(done);
            }
            // "Mount(0): Pixel 8 -> mtp://Google_Pixel_8_123/"
            if let Some(rest) = trimmed.split_once(": ").map(|(_, r)| r) {
                if let Some((name, uri)) = rest.split_once(" -> ") {
                    current = Some(GvfsEntry {
                        name: name.trim().to_string(),
                        uri: uri.trim().to_string(),
                        mounted: true,
                        activation_root: Some(uri.trim().to_string()),
                    });
                }
            }
        } else if trimmed.starts_with("Volume(") {
            if let Some(done) = current.take() {
                out.push(done);
            }
            if let Some(rest) = trimmed.split_once(": ").map(|(_, r)| r) {
                current = Some(GvfsEntry {
                    name: rest.trim().to_string(),
                    uri: String::new(),
                    mounted: false,
                    activation_root: None,
                });
            }
        } else if let Some(rest) = trimmed
            .strip_prefix("activation_root=")
            .or_else(|| trimmed.strip_prefix("activation_root: "))
            .or_else(|| trimmed.strip_prefix("activation_root:"))
        {
            // GVfs prints "activation_root=mtp://…" inside a volume block.
            if let Some(entry) = current.as_mut() {
                let uri = rest.trim().to_string();
                if entry.uri.is_empty() {
                    entry.uri = uri.clone();
                }
                entry.activation_root = Some(uri);
            }
        } else if let Some(rest) = trimmed.strip_prefix("default_location=") {
            if let Some(entry) = current.as_mut() {
                let uri = rest.trim().to_string();
                if entry.uri.is_empty() {
                    entry.uri = uri;
                }
            }
        } else if trimmed.starts_with("Drive(") || trimmed.starts_with("--") {
            if let Some(done) = current.take() {
                out.push(done);
            }
        }
    }
    if let Some(done) = current.take() {
        out.push(done);
    }
    out
}

/// Only phones/cameras belong in the sidebar; ignore ssh/smb/etc.
fn is_phone_uri(uri: &str) -> bool {
    uri.starts_with("mtp://") || uri.starts_with("gphoto2://") || uri.starts_with("afc://")
}

/// File shares GVfs can mount on demand: SMB, SSH (sftp), FTP, WebDAV, NFS.
fn is_network_uri(uri: &str) -> bool {
    ["sftp://", "smb://", "ftp://", "ftps://", "dav://", "davs://", "nfs://"]
        .iter()
        .any(|p| uri.starts_with(p))
}

/// A sidebar label for a share: "Public on nas", or just the host.
fn network_name(uri: &str) -> String {
    let rest = uri.split_once("://").map(|(_, r)| r).unwrap_or(uri);
    let rest = rest.trim_end_matches('/');
    let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let share = path.rsplit('/').next().unwrap_or("");
    if uri.starts_with("smb://") && !share.is_empty() {
        format!("{} on {}", share, host)
    } else if host.is_empty() {
        uri.to_string()
    } else {
        host.to_string()
    }
}

/// Turn what the user typed into a URI GVfs understands.
///
/// `smb://nas/share` stays as it is, `ssh://me@host` becomes `sftp://` (GVfs has
/// no ssh backend), and a bare host defaults to SSH, the way Nautilus does.
pub fn parse_server_address(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter a server address, such as smb://nas/share or ssh://user@host.".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace()) {
        return Err("A server address cannot contain spaces.".to_string());
    }
    match trimmed.split_once("://") {
        Some((scheme, rest)) => {
            let scheme = scheme.to_ascii_lowercase();
            let scheme = if scheme == "ssh" { "sftp".to_string() } else { scheme };
            const ALLOWED: [&str; 7] = ["smb", "sftp", "ftp", "ftps", "dav", "davs", "nfs"];
            if !ALLOWED.contains(&scheme.as_str()) {
                return Err(format!("“{}” is not a supported kind of server.", scheme));
            }
            if rest.trim_matches('/').is_empty() {
                return Err("The server address is missing a host name.".to_string());
            }
            Ok(format!("{}://{}", scheme, rest))
        }
        // No scheme: Nautilus treats a bare host as an SSH connection.
        None => Ok(format!("sftp://{}", trimmed)),
    }
}

fn gvfs_local_path(uri: &str) -> Option<String> {
    // Ask gvfs for the real mount point; fall back to the user's gvfs dir.
    if let Ok(info) = run("gio", &["info", uri]) {
        for line in info.lines() {
            if let Some(rest) = line.trim().strip_prefix("local path:") {
                let p = rest.trim();
                if p.starts_with('/') {
                    return Some(p.to_string());
                }
            }
        }
    }
    // No answer from gvfs: look for the folder it names after this URI.
    //
    // Picking "the most recently modified folder in /run/user/<uid>/gvfs"
    // (what this used to do) hands back whichever mount touched last, so two
    // connected devices can open each other's folder.
    let uid = unsafe { libc::getuid() };
    let dir = format!("/run/user/{}/gvfs", uid);
    let key = gvfs_dir_key(uri);
    let mut all: Vec<(std::time::SystemTime, String, String)> = Vec::new();
    for entry in std::fs::read_dir(&dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Ok(meta) = entry.metadata() {
            let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            all.push((modified, name.to_lowercase(), format!("{}/{}", dir, name)));
        }
    }
    let mut matching: Vec<&(std::time::SystemTime, String, String)> = all
        .iter()
        .filter(|(_, lower, _)| !key.is_empty() && lower.contains(&key))
        .collect();
    // Exactly one mount folder and nothing to match against: unambiguous.
    if matching.is_empty() && all.len() == 1 {
        matching = all.iter().collect();
    }
    matching
        .into_iter()
        .max_by_key(|(modified, _, _)| *modified)
        .map(|(_, _, path)| path.clone())
}

/// The part of a GVfs folder name that identifies this URI: gvfs names its
/// mount folders "mtp:host=Pixel_8", "smb-share:server=nas,share=public", …, so
/// the authority (and the share, for SMB) is what to match on.
fn gvfs_dir_key(uri: &str) -> String {
    let rest = uri.split_once("://").map(|(_, r)| r).unwrap_or(uri);
    let rest = rest.trim_end_matches('/');
    let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let host = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
    let share = path.rsplit('/').next().unwrap_or("");
    let mut key = host.to_lowercase();
    if uri.starts_with("smb://") && !share.is_empty() {
        key.push_str(&format!(",share={}", share.to_lowercase()));
    }
    key
}

/// Phones, cameras and network shares, straight from GVfs (slow: never call
/// this on a hot path).
fn gvfs_volumes() -> Vec<Volume> {
    let Ok(text) = run("gio", &["mount", "-li"]) else {
        return Vec::new();
    };
    let mut unique: Vec<GvfsEntry> = Vec::new();
    for entry in parse_gio_mounts(&text) {
        if !is_phone_uri(&entry.uri) && !is_network_uri(&entry.uri) {
            continue;
        }
        // The same URI is reported twice: once by the volume monitor with the
        // model name, once as a shadow "mtp" daemon mount. Keep the nice one.
        if let Some(seen) = unique.iter_mut().find(|e| e.uri == entry.uri) {
            if seen.name == "mtp" && entry.name != "mtp" {
                seen.name = entry.name;
            }
            if !seen.mounted && entry.mounted {
                seen.mounted = true;
            }
            continue;
        }
        unique.push(entry);
    }

    let mut out = Vec::new();
    for entry in unique {
        let phone = is_phone_uri(&entry.uri);
        let path = if entry.mounted {
            gvfs_local_path(&entry.uri).unwrap_or_default()
        } else {
            String::new()
        };
        let (total, free) = if path.is_empty() {
            (0, 0)
        } else {
            statvfs(Path::new(&path))
        };
        out.push(Volume {
            id: entry.uri.clone(),
            name: if phone { entry.name.clone() } else { network_name(&entry.uri) },
            path,
            kind: if phone { "phone" } else { "network" }.to_string(),
            total,
            free,
            removable: phone,
            mounted: entry.mounted,
            device: Some(entry.uri),
            fs_type: Some(if phone { "mtp" } else { "gvfs" }.to_string()),
            transport: if phone { Some("usb".to_string()) } else { None },
        });
    }
    out
}

/* ------------------------------------------------------------------ listing */

/// The cached phone list. Returns immediately: when the cache is stale a worker
/// thread refreshes it and the next call (or the hotplug watcher) picks it up.
pub fn phone_volumes_cached() -> Vec<Volume> {
    let (items, stale, busy) = {
        let guard = PHONE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let stale = guard.at.map(|t| t.elapsed() > PHONE_TTL).unwrap_or(true);
        (guard.items.clone(), stale, guard.refreshing)
    };
    if stale && !busy {
        {
            let mut guard = PHONE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            if guard.refreshing {
                return items;
            }
            guard.refreshing = true;
        }
        std::thread::spawn(|| {
            let fresh = gvfs_volumes();
            let mut guard = PHONE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            guard.items = fresh;
            guard.at = Some(Instant::now());
            guard.refreshing = false;
        });
    }
    items
}

/// Forget the cached phone list, e.g. right after mounting or unmounting one.
pub fn invalidate_phone_cache() {
    let mut guard = PHONE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    guard.at = None;
}

pub fn list() -> Vec<Volume> {
    let mut out: Vec<Volume> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let home = home_dir();

    if let Ok(contents) = std::fs::read_to_string("/proc/self/mounts") {
        for line in contents.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 3 {
                continue;
            }
            let device = parts[0];
            let mount = unescape_mount(parts[1]);
            let fstype = parts[2];
            if !REAL_FS.contains(&fstype) || device.starts_with("/dev/loop") {
                continue;
            }
            if mount.starts_with("/var/lib/") || mount.starts_with("/snap") {
                continue;
            }
            if !Path::new(&mount).is_dir() || skip_mount(&mount, &home) || !seen.insert(mount.clone())
            {
                continue;
            }
            let (total, free) = statvfs(Path::new(&mount));
            let removable = mount.starts_with("/run/media")
                || mount.starts_with("/media")
                || mount.starts_with("/mnt");
            let kind = if fstype.starts_with("nfs") || fstype == "cifs" {
                "network"
            } else if removable {
                "external"
            } else if mount == "/" || mount == home {
                "internal"
            } else {
                "volume"
            };
            out.push(Volume {
                id: mount.clone(),
                name: pretty_name(&mount),
                path: mount,
                kind: kind.to_string(),
                total,
                free,
                removable,
                mounted: true,
                device: device.starts_with("/dev/").then(|| device.to_string()),
                fs_type: Some(fstype.to_string()),
                transport: None,
            });
        }
    }

    // Plugged-in but unmounted media (sticks, cards, USB disks).
    if let Ok(json) = run(
        "lsblk",
        &[
            "-J",
            "-o",
            "NAME,PATH,TYPE,RM,HOTPLUG,TRAN,FSTYPE,LABEL,MOUNTPOINT,SIZE",
        ],
    ) {
        for vol in parse_lsblk(&json) {
            let known = out
                .iter()
                .any(|v| v.path == vol.path || (vol.device.is_some() && v.device == vol.device));
            if !known {
                out.push(vol);
            }
        }
    }

    // Phones, cameras and GVfs network shares (cached; see `phone_volumes_cached`).
    for vol in phone_volumes_cached() {
        if !out.iter().any(|v| v.id == vol.id) {
            out.push(vol);
        }
    }

    if !out.iter().any(|v| v.path == "/") {
        let (total, free) = statvfs(Path::new("/"));
        out.insert(
            0,
            Volume {
                id: "/".into(),
                name: "Macintosh HD".into(),
                path: "/".into(),
                kind: "internal".into(),
                total,
                free,
                removable: false,
                mounted: true,
                device: None,
                fs_type: None,
                transport: None,
            },
        );
    }
    out.sort_by_key(|v| match v.kind.as_str() {
        "internal" => 0,
        "volume" => 1,
        "external" => 2,
        "phone" => 3,
        _ => 4,
    });
    out
}

pub fn volumes() -> Vec<Volume> {
    list()
}

/* ------------------------------------------------------------ mount/unmount */

pub fn parse_udisks_mount(output: &str) -> Option<String> {
    // "Mounted /dev/sdb1 at /run/media/lesley/STICK."
    let line = output.lines().find(|l| l.trim_start().starts_with("Mounted"))?;
    let at = line.find(" at ")?;
    let rest = line[at + 4..].trim().trim_end_matches('.').trim();
    rest.starts_with('/').then(|| rest.to_string())
}

/// Mount a device node (`/dev/sdb1`) or a GVfs URI (`mtp://...`). Returns the
/// directory it became available at.
pub fn mount(target: &str) -> Result<String, String> {
    if target.contains("://") {
        let out = run("gio", &["mount", target])?;
        let _ = out;
        invalidate_phone_cache();
        gvfs_local_path(target).ok_or_else(|| {
            "The phone mounted, but its folder could not be located.".to_string()
        })
    } else if target.starts_with("/dev/") {
        let out = run("udisksctl", &["mount", "-b", target])?;
        parse_udisks_mount(&out).ok_or_else(|| {
            format!("{} mounted, but the mount point was not reported.", target)
        })
    } else {
        Err(format!("“{}” is not a device or a mountable URI.", target))
    }
}

/// Connect to `address` (SMB, SSH, FTP, WebDAV or NFS) and return the folder it
/// became available at. Mounts are remembered by GVfs, so they stay in the
/// sidebar while they are connected.
pub fn connect(address: &str) -> Result<String, String> {
    let uri = parse_server_address(address)?;
    // Already mounted: no need to ask GVfs (it would answer "already mounted").
    if let Some(path) = gvfs_local_path(&uri) {
        if Path::new(&path).is_dir() {
            return Ok(path);
        }
    }
    run("gio", &["mount", &uri])?;
    invalidate_phone_cache();
    gvfs_local_path(&uri)
        .ok_or_else(|| "The server connected, but its folder could not be located.".to_string())
}

pub fn unmount(target: &str) -> Result<(), String> {
    if target.contains("://") {
        let out = run("gio", &["mount", "-u", target]).map(|_| ());
        invalidate_phone_cache();
        return out;
    }
    if target.starts_with("/dev/") {
        return run("udisksctl", &["unmount", "-b", target]).map(|_| ());
    }
    // A mount point: find the device behind it and hand that to udisks.
    let device = std::fs::read_to_string("/proc/self/mounts")
        .ok()
        .and_then(|text| {
            text.lines().find_map(|line| {
                let parts: Vec<&str> = line.split_whitespace().collect();
                (parts.len() > 1 && parts[1] == target).then(|| parts[0].to_string())
            })
        })
        .ok_or_else(|| format!("“{}” is not a mounted device.", target))?;
    if device.starts_with("/dev/") {
        run("udisksctl", &["unmount", "-b", &device]).map(|_| ())
    } else {
        Err(format!("“{}” is not a mounted device.", target))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_root_volume() {
        let vols = list();
        assert!(vols.iter().any(|v| v.path == "/"));
        assert!(vols[0].total > 0);
    }

    #[test]
    fn parses_lsblk_removable_media() {
        let json = r#"{"blockdevices":[
          {"name":"sda","path":"/dev/sda","type":"disk","rm":true,"hotplug":true,"tran":"usb",
           "fstype":null,"label":null,"mountpoint":null,"size":"3.8G","children":[
             {"name":"sda1","path":"/dev/sda1","type":"part","rm":true,"hotplug":true,"tran":"usb",
              "fstype":"exfat","label":"PHONE CARD","mountpoint":null,"size":"3.7G"},
             {"name":"sda2","path":"/dev/sda2","type":"part","rm":true,"hotplug":true,"tran":"usb",
              "fstype":"iso9660","label":"CD","mountpoint":"/run/media/lesley/CD","size":"80M"}
           ]},
          {"name":"nvme0n1","path":"/dev/nvme0n1","type":"disk","rm":false,"hotplug":false,
           "tran":"nvme","fstype":null,"label":null,"mountpoint":null,"children":[
             {"name":"nvme0n1p1","path":"/dev/nvme0n1p1","type":"part","rm":false,"hotplug":false,
              "tran":"nvme","fstype":"vfat","label":"EFI","mountpoint":"/boot/efi"}]}
        ]}"#;
        let vols = parse_lsblk(json);
        assert_eq!(vols.len(), 2, "only the two USB partitions qualify");
        let unmounted = &vols[0];
        assert_eq!(unmounted.id, "/dev/sda1");
        assert_eq!(unmounted.name, "PHONE CARD");
        assert!(!unmounted.mounted);
        assert!(unmounted.path.is_empty());
        assert_eq!(unmounted.kind, "external");
        let mounted = &vols[1];
        assert!(mounted.mounted);
        assert_eq!(mounted.path, "/run/media/lesley/CD");
    }

    #[test]
    fn ignores_internal_disks() {
        let json = r#"{"blockdevices":[{"name":"nvme0n1p2","path":"/dev/nvme0n1p2","type":"part",
          "rm":false,"hotplug":false,"tran":"nvme","fstype":"btrfs","label":"fedora",
          "mountpoint":"/","size":"200G"}]}"#;
        assert!(parse_lsblk(json).is_empty());
    }

    /// The exact format gvfs 1.60 prints (the earlier fixture guessed ':' and
    /// missed real phones).
    #[test]
    fn parses_real_gio_output_from_a_redmi_phone() {
        let text = r#"Drive(0): HFM256GDGTNG-87A0A
  is_removable=0
  Volume(0): 100 GB Volume
    Type: GProxyVolume (GProxyVolumeMonitorUDisks2)
    should_automount=0
Volume(0): Redmi Note 13
  Type: GProxyVolume (GProxyVolumeMonitorMTP)
  ids:
   unix-device: '/dev/bus/usb/003/017'
  activation_root=mtp://Xiaomi_Redmi_Note_13_a06b93a7/
  themed icons:  [phone]
  can_mount=1
  can_eject=0
  should_automount=1
  Mount(0): Redmi Note 13 -> mtp://Xiaomi_Redmi_Note_13_a06b93a7/
    Type: GProxyShadowMount (GProxyVolumeMonitorMTP)
    default_location=mtp://Xiaomi_Redmi_Note_13_a06b93a7/
    can_unmount=1
Mount(1): mtp -> mtp://Xiaomi_Redmi_Note_13_a06b93a7/
  Type: GDaemonMount
  default_location=mtp://Xiaomi_Redmi_Note_13_a06b93a7/
  is_shadowed=1
"#;
        let entries = parse_gio_mounts(text);
        let phones: Vec<_> = entries
            .iter()
            .filter(|e| is_phone_uri(&e.uri))
            .collect();
        assert!(!phones.is_empty(), "the phone must be discovered");
        // Both the channel and the volume point at the same URI.
        let uri = "mtp://Xiaomi_Redmi_Note_13_a06b93a7/";
        assert!(phones.iter().all(|p| p.uri == uri));
        // The indented Mount(0) inside the volume block carries the model name.
        assert!(phones.iter().any(|p| p.mounted && p.name == "Redmi Note 13"));
        assert!(phones
            .iter()
            .any(|p| p.activation_root.as_deref() == Some(uri)));
    }

    #[test]
    fn parses_gio_phone_list() {
        let text = r#"Drive(0): Pixel 8
  Type: GProxyDrive (GProxyVolumeMonitorMTP)
  Volume(0): Pixel 8
    Type: GProxyVolume (GProxyVolumeMonitorMTP)
    activation_root: mtp://Google_Pixel_8_1234/
Drive(1): Card reader
  Volume(0): SD card
    Type: GProxyVolume (GProxyVolumeMonitorUDisks2)
    activation_root: file:///dev/sdb1
Mount(0): Pixel 8 -> mtp://Google_Pixel_8_1234/
  Type: GProxyMount (GProxyVolumeMonitorMTP)
"#;
        let entries = parse_gio_mounts(text);
        let phones: Vec<_> = entries
            .iter()
            .filter(|e| e.activation_root.as_deref().map(is_phone_uri).unwrap_or(false))
            .collect();
        assert_eq!(phones.len(), 2);
        assert!(entries.iter().any(|e| e.mounted && e.uri == "mtp://Google_Pixel_8_1234/"));
    }

    #[test]
    fn normalises_server_addresses() {
        assert_eq!(parse_server_address("smb://nas/Public").unwrap(), "smb://nas/Public");
        assert_eq!(parse_server_address("ssh://me@host").unwrap(), "sftp://me@host");
        assert_eq!(parse_server_address(" me@host ").unwrap(), "sftp://me@host");
        assert!(parse_server_address("").is_err());
        assert!(parse_server_address("gopher://host").is_err());
        assert!(parse_server_address("smb://").is_err());
        assert!(parse_server_address("smb://nas/my share").is_err());
    }

    #[test]
    fn network_names_read_well() {
        assert_eq!(network_name("smb://nas/Public"), "Public on nas");
        assert_eq!(network_name("sftp://me@host:2222/"), "host:2222");
        assert_eq!(network_name("smb://nas/"), "nas");
    }

    #[test]
    fn parses_udisks_mount_output() {
        assert_eq!(
            parse_udisks_mount("Mounted /dev/sdb1 at /run/media/lesley/STICK."),
            Some("/run/media/lesley/STICK".to_string())
        );
        assert_eq!(parse_udisks_mount("Error: device is already mounted"), None);
    }

    #[test]
    fn rejects_non_device_targets() {
        assert!(mount("not-a-device").is_err());
        assert!(unmount("/definitely/not/mounted").is_err());
    }
}
