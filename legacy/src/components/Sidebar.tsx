import { useMemo, useState } from "react";
import { useFinder, useStore } from "../store";
import { api } from "../lib/api";
import { Icon } from "../lib/icons";
import { TAG_COLORS } from "../lib/types";
import { formatSize } from "../lib/format";
import { dropIsCopy } from "../lib/dnd";
import type { Volume } from "../lib/types";

const FAVORITES: { key: string; label: string; icon: string; tint?: string }[] = [
  { key: "home", label: "Home", icon: "home" },
  { key: "desktop", label: "Desktop", icon: "desktop" },
  { key: "documents", label: "Documents", icon: "document" },
  { key: "downloads", label: "Downloads", icon: "download", tint: "tinted-orange" },
  { key: "pictures", label: "Pictures", icon: "picture", tint: "tinted-purple" },
  { key: "music", label: "Music", icon: "music", tint: "tinted-green" },
  { key: "videos", label: "Videos", icon: "video", tint: "tinted-teal" },
  { key: "applications", label: "Applications", icon: "apps" },
];

function SectionHead({
  id,
  label,
  count,
}: {
  id: string;
  label: string;
  count?: number;
}) {
  const open = useStore((s) => s.sectionOpen[id] !== false);
  const toggle = useStore((s) => s.toggleSection);
  return (
    <button className="side-group-head" onClick={() => toggle(id)}>
      <span className={`glyph${open ? "" : " closed"}`} style={{ display: "grid" }}>
        <Icon name="chevronDown" size={10} strokeWidth={2.6} />
      </span>
      <span>{label}</span>
      {count !== undefined ? (
        <span style={{ marginLeft: "auto", opacity: 0.6, letterSpacing: 0 }}>{count}</span>
      ) : null}
    </button>
  );
}

function Row({
  label,
  icon,
  tint,
  path,
  extra,
  children,
  onContext,
  color,
}: {
  label: string;
  icon?: string;
  tint?: string;
  path: string;
  extra?: React.ReactNode;
  children?: React.ReactNode;
  /** Gets the click position so the menu opens under the pointer. */
  onContext?: (path: string, x: number, y: number) => void;
  color?: string;
}) {
  const cwd = useStore((s) => s.cwd);
  const navigate = useStore((s) => s.navigate);
  const moveTo = useStore((s) => s.moveTo);
  const [over, setOver] = useState(false);
  const active = cwd === path || (path !== "/" && cwd.startsWith(path + "/"));

  return (
    <div
      className={`side-row${active ? " active" : ""}${over ? " drag-over" : ""}`}
      onClick={() => void navigate(path, { columnReset: true })}
      onContextMenu={(e) => {
        e.preventDefault();
        onContext?.(path, e.clientX, e.clientY);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("x-finder-paths")) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData("x-finder-paths");
        if (!raw) return;
        e.preventDefault();
        moveTo(JSON.parse(raw) as string[], path, dropIsCopy(e));
      }}
      title={path}
    >
      <span className={`side-icon ${tint ?? ""}`}>
        {color ? (
          <span className="tag-dot" style={{ background: color, width: 11, height: 11 }} />
        ) : (
          <Icon name={icon ?? "folder"} size={15} />
        )}
      </span>
      <span className="side-label">{label}</span>
      {children}
      {extra}
    </div>
  );
}

export function Sidebar() {
  const s = useFinder((st) => ({
    boot: st.boot,
    cwd: st.cwd,
    entries: st.entries,
    extraFavorites: st.extraFavorites,
    moveTo: st.moveTo,
    navigate: st.navigate,
    openTrash: st.openTrash,
    recent: st.recent,
    refreshVolumes: st.refreshVolumes,
    removeFavorite: st.removeFavorite,
    sectionOpen: st.sectionOpen,
    setContext: st.setContext,
    setDialog: st.setDialog,
    setSelection: st.setSelection,
    setTagFilter: st.setTagFilter,
    sidebarCollapsed: st.sidebarCollapsed,
    sidebarWidth: st.sidebarWidth,
    tagFilter: st.tagFilter,
    tags: st.tags,
    toast: st.toast,
    toggleSection: st.toggleSection,
    trashOpen: st.trashOpen,
    trashSummary: st.trashSummary,
    volumes: st.volumes,
  }));
  const favorites = useMemo(() => {
    const list: { label: string; path: string; icon: string; tint?: string }[] = [];
    for (const f of FAVORITES) {
      const p = f.key === "applications" ? (s.boot?.dirs.applications ?? "/usr/share/applications") : s.boot?.dirs[f.key];
      if (p) list.push({ label: f.label, path: p, icon: f.icon, tint: f.tint });
    }
    for (const f of s.extraFavorites) {
      if (!list.some((x) => x.path === f.path)) list.push({ ...f, icon: "folder" });
    }
    return list;
  }, [s.boot, s.extraFavorites]);

  const rootVolume = s.volumes.find((v) => v.path === "/");
  const usedPct = rootVolume && rootVolume.total > 0
    ? Math.min(100, ((rootVolume.total - rootVolume.free) / rootVolume.total) * 100)
    : 0;

  const tagCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const tags of Object.values(s.tags)) {
      for (const t of tags) counts[t] = (counts[t] ?? 0) + 1;
    }
    return counts;
  }, [s.tags]);

  return (
    <aside
      className={`sidebar${s.sidebarCollapsed ? " collapsed" : ""}`}
      style={{ width: s.sidebarWidth }}
    >
      <div className="sidebar-scroll">
        {s.sectionOpen.favorites !== false ? (
          <div className="side-group">
            <SectionHead id="favorites" label="Favorites" />
            {favorites.map((f) => (
              <Row
                key={f.path}
                label={f.label}
                icon={f.icon}
                tint={f.tint}
                path={f.path}
                onContext={(p, x, y) =>
                  s.setContext({ x, y, target: "sidebar", sidebar: { type: "favorite", id: p } })
                }
              >
                {s.extraFavorites.some((x) => x.path === f.path) ? (
                  <button
                    className="side-eject"
                    title="Remove from Sidebar"
                    onClick={(e) => {
                      e.stopPropagation();
                      s.removeFavorite(f.path);
                    }}
                  >
                    <Icon name="x" size={9} strokeWidth={2.6} />
                  </button>
                ) : null}
              </Row>
            ))}
          </div>
        ) : (
          <SectionHead id="favorites" label="Favorites" />
        )}

        {s.sectionOpen.locations !== false ? (
          <div className="side-group">
            <SectionHead id="locations" label="Locations" />
            {s.volumes.map((v) => (
              <VolumeRow key={v.id} volume={v} />
            ))}
            {s.volumes.length === 0 ? (
              <div className="sidebar-empty">No mounted volumes.</div>
            ) : null}
            <div
              className="side-row side-connect-row"
              title="Connect to Server…"
              onClick={() => s.setDialog({ kind: "connectServer" })}
            >
              <span className="side-icon tinted-gray">
                <Icon name="plug" size={14} />
              </span>
              <span className="side-label" style={{ color: "var(--text-2)" }}>
                Connect to Server…
              </span>
            </div>
          </div>
        ) : (
          <SectionHead id="locations" label="Locations" />
        )}

        {s.sectionOpen.tags !== false ? (
          <div className="side-group">
            <SectionHead id="tags" label="Tags" />
            {TAG_COLORS.map((t) => (
              <div
                key={t.id}
                className={`side-row side-tag-row${s.tagFilter === t.id ? " active" : ""}`}
                onClick={() => s.setTagFilter(s.tagFilter === t.id ? null : t.id)}
                onContextMenu={(e) => e.preventDefault()}
              >
                <span className="side-icon" style={{ color: t.hex }}>
                  <span className="tag-dot" style={{ background: t.hex, width: 11, height: 11 }} />
                </span>
                <span className="side-label">{t.label}</span>
                {tagCounts[t.id] ? <span className="side-count">{tagCounts[t.id]}</span> : null}
              </div>
            ))}
          </div>
        ) : (
          <SectionHead id="tags" label="Tags" />
        )}

        {s.sectionOpen.recent !== false ? (
          <div className="side-group">
            <SectionHead id="recent" label="Recent" />
            {s.recent.length === 0 ? (
              <div className="sidebar-empty">Opened files appear here.</div>
            ) : (
              s.recent.slice(0, 8).map((r) => (
                <div
                  key={r.path}
                  className={`side-row${s.cwd === r.path ? " active" : ""}`}
                  title={r.path}
                  onClick={() => {
                    if (r.is_dir) void s.navigate(r.path);
                    else {
                      void s.navigate(r.path.replace(/\/[^/]+$/, "") || "/");
                      s.setSelection([r.path], r.path);
                    }
                  }}
                >
                  <span className="side-icon tinted-gray">
                    <Icon name="clock" size={14} />
                  </span>
                  <span className="side-label">{r.name}</span>
                </div>
              ))
            )}
            <div
              className="side-row"
              onClick={() => void s.navigate(s.boot?.dirs.home ?? "/", { columnReset: true })}
            >
              <span className="side-icon tinted-gray">
                <Icon name="refresh" size={13} />
              </span>
              <span className="side-label" style={{ color: "var(--text-2)" }}>
                Recently Modified
              </span>
            </div>
          </div>
        ) : (
          <SectionHead id="recent" label="Recent" />
        )}

        <div className="side-group">
          <div
            className={`side-row${s.trashOpen ? " active" : ""}`}
            onClick={() => void s.openTrash()}
            title="Trash"
          >
            <span className="side-icon tinted-gray">
              <Icon name="trash" size={15} />
            </span>
            <span className="side-label">Trash</span>
            {s.trashSummary.count ? <span className="side-count">{s.trashSummary.count}</span> : null}
          </div>
        </div>
      </div>

      <div className="side-footer">
        <Icon name="drive" size={12} />
        <span
          className="truncate"
          title={rootVolume ? `${formatSize(rootVolume.free)} available` : undefined}
        >
          {rootVolume
            ? `${formatSize(rootVolume.free)} available`
            : `${(s.entries.length + 0).toString()} items`}
        </span>
        <span style={{ marginLeft: "auto", opacity: 0.7 }}>
          {rootVolume ? `${usedPct.toFixed(0)}% used` : ""}
        </span>
      </div>
    </aside>
  );
}

function VolumeRow({ volume }: { volume: Volume }) {
  const cwd = useStore((s) => s.cwd);
  const navigate = useStore((s) => s.navigate);
  const setContext = useStore((s) => s.setContext);
  const refreshVolumes = useStore((s) => s.refreshVolumes);
  const toast = useStore((s) => s.toast);
  const home = useStore((s) => s.boot?.home ?? "/");
  const [busy, setBusy] = useState(false);

  const mounted = volume.mounted && volume.path !== "";
  const active = mounted && (cwd === volume.path || cwd.startsWith(volume.path + "/"));
  const pct = volume.total > 0 ? Math.min(100, ((volume.total - volume.free) / volume.total) * 100) : 0;
  const icon =
    volume.kind === "phone"
      ? "smartphone"
      : volume.kind === "network"
        ? "server"
        : volume.transport === "usb"
          ? "usb"
          : "drive";

  const connect = async () => {
    if (mounted) {
      void navigate(volume.path, { columnReset: true });
      return;
    }
    if (!volume.device || busy) return;
    setBusy(true);
    try {
      const path = await api.mount(volume.device);
      await refreshVolumes();
      toast(`“${volume.name}” connected`, "success");
      if (path) void navigate(path, { columnReset: true });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.unmount(volume.device ?? volume.path);
      await refreshVolumes();
      toast(`“${volume.name}” disconnected`, "success");
      if (active) void navigate(home, { columnReset: true });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div
        className={`side-row${active ? " active" : ""}${mounted ? "" : " disconnected"}`}
        onClick={() => void connect()}
        onContextMenu={(e) => {
          e.preventDefault();
          setContext({
            x: e.clientX,
            y: e.clientY,
            target: "sidebar",
            sidebar: { type: "volume", id: mounted ? volume.path : (volume.device ?? volume.path) },
          });
        }}
        title={
          mounted
            ? `${volume.path}${volume.fs_type ? ` · ${volume.fs_type}` : ""} · ${formatSize(volume.free)} available`
            : `Not mounted · click to connect${volume.fs_type ? ` (${volume.fs_type})` : ""}`
        }
      >
        <span className={`side-icon ${volume.kind === "network" ? "tinted-gray" : ""}`}>
          <Icon name={icon} size={15} />
        </span>
        <span className="side-label">{volume.name}</span>
        {busy ? (
          <span className="side-busy" aria-label="working">
            <i />
          </span>
        ) : mounted && volume.removable ? (
          <button
            className="side-eject"
            title="Disconnect"
            onClick={(e) => {
              e.stopPropagation();
              void disconnect();
            }}
          >
            <Icon name="eject" size={13} />
          </button>
        ) : !mounted ? (
          <span className="side-connect" title="Connect">
            <Icon name="plug" size={13} />
          </span>
        ) : null}
      </div>
      {volume.kind === "internal" ? (
        <div className="side-capacity" title={`${pct.toFixed(0)}% of ${formatSize(volume.total)} used`}>
          <i style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </>
  );
}
