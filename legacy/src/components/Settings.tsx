import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { DEFAULT_PREFS, useFinder } from "../store";
import { Icon } from "../lib/icons";
import { TAG_COLORS } from "../lib/types";
import { formatSize } from "../lib/format";
import type { ViewMode } from "../lib/types";
import { Slider } from "./Slider";

type Tab = "general" | "sidebar" | "tags" | "shortcuts" | "advanced";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "general", label: "General", icon: "gear" },
  { id: "sidebar", label: "Sidebar", icon: "sidebar" },
  { id: "tags", label: "Tags", icon: "tag" },
  { id: "shortcuts", label: "Shortcuts", icon: "keyboard" },
  { id: "advanced", label: "Advanced", icon: "info" },
];

const SHORTCUTS: [string, string][] = [
  ["⌘Z / Ctrl+Z", "Undo the last copy, move, rename or delete"],
  ["Shift+⌘R / Ctrl+Shift+R", "Rename several items at once"],
  ["⌘C / Ctrl+C", "Copy the selection"],
  ["⌘X / Ctrl+X", "Cut the selection"],
  ["⌘V / Ctrl+V", "Paste into this folder"],
  ["⌘A / Ctrl+A", "Select all"],
  ["F2", "Rename"],
  ["Delete", "Move to Trash"],
  ["Shift+Delete", "Delete permanently"],
  ["⌘N / Ctrl+N", "New window"],
  ["Shift+⌘N / Ctrl+Shift+N", "New folder"],
  ["Ctrl+T", "New tab"],
  ["Ctrl+W", "Close tab (or the window)"],
  ["Ctrl+Tab / Ctrl+PageUp, PageDown", "Next / previous tab"],
  ["⌘L / Ctrl+L", "Go to folder"],
  ["⌘F / Ctrl+F", "Search"],
  ["F5 / ⌘R", "Reload"],
  ["Ctrl+H", "Show or hide hidden files"],
  ["Ctrl+1 … Ctrl+4", "Icons, list, columns, gallery"],
  ["Ctrl++ / Ctrl+- / Ctrl+0", "Bigger, smaller, reset icons"],
  ["Space", "Quick Look"],
  ["Return", "Open the selection"],
  ["Alt+Return", "Get Info"],
  ["Alt+← / Alt+→", "Back / forward"],
  ["Backspace / Alt+↑", "Enclosing folder"],
  ["Alt+Home", "Home folder"],
  ["⌘, / Ctrl+,", "Settings"],
  ["Esc", "Close previews, menus and sheets"],
];

const VIEW_LABELS: Record<ViewMode, string> = {
  icon: "Icons",
  list: "List",
  column: "Columns",
  gallery: "Gallery",
};

function Switch({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="set-row">
      <span className="set-label">
        {label}
        {hint ? <span className="set-hint">{hint}</span> : null}
      </span>
      <button
        className={`toggle${checked ? " on" : ""}`}
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
      >
        <i />
      </button>
    </label>
  );
}

export function Settings() {
  const s = useFinder((st) => ({
    autoMount: st.autoMount,
    boot: st.boot,
    extraFavorites: st.extraFavorites,
    foldersOnTop: st.foldersOnTop,
    iconSize: st.iconSize,
    navigate: st.navigate,
    removeFavorite: st.removeFavorite,
    resetSettings: st.resetSettings,
    sectionOpen: st.sectionOpen,
    setAutoMount: st.setAutoMount,
    setDialog: st.setDialog,
    setFoldersOnTop: st.setFoldersOnTop,
    setIconSize: st.setIconSize,
    setSettingsOpen: st.setSettingsOpen,
    setShowHidden: st.setShowHidden,
    setSidebarWidth: st.setSidebarWidth,
    setSingleClickOpen: st.setSingleClickOpen,
    setTheme: st.setTheme,
    settingsOpen: st.settingsOpen,
    setViewMode: st.setViewMode,
    showHidden: st.showHidden,
    sidebarWidth: st.sidebarWidth,
    singleClickOpen: st.singleClickOpen,
    tags: st.tags,
    theme: st.theme,
    toast: st.toast,
    toggleSection: st.toggleSection,
    viewMode: st.viewMode,
    volumes: st.volumes,
  }));
  const [tab, setTab] = useState<Tab>("general");

  // Only listen while the window is open. A capture-phase listener that
  // swallows Escape permanently would stop every other Escape in the app
  // (closing sheets, Quick Look, the path field, clearing the selection).
  useEffect(() => {
    if (!s.settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        s.setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [s.settingsOpen]);

  if (!s.settingsOpen) return null;
  const close = () => s.setSettingsOpen(false);
  const tagCounts: Record<string, number> = {};
  for (const tags of Object.values(s.tags)) for (const t of tags) tagCounts[t] = (tagCounts[t] ?? 0) + 1;
  const rootVolume = s.volumes.find((v) => v.path === "/");

  return createPortal(
    <div className="sheet-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="settings" onMouseDown={(e) => e.stopPropagation()}>
        <header className="settings-head">
          <div className="traffic-lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div className="settings-tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                className={`settings-tab${tab === t.id ? " active" : ""}`}
                onClick={() => setTab(t.id)}
              >
                <Icon name={t.icon} size={14} />
                {t.label}
              </button>
            ))}
          </div>
          <button className="ql-btn close" onClick={close} title="Close (Esc)">
            <Icon name="x" size={12} strokeWidth={2.4} />
          </button>
        </header>

        <div className="settings-body">
          {tab === "general" ? (
            <>
              <section>
                <h3>Appearance</h3>
                <div className="set-segmented">
                  {(["light", "dark", "system"] as const).map((mode) => (
                    <button
                      key={mode}
                      className={s.theme === mode ? "active" : ""}
                      onClick={() => s.setTheme(mode)}
                    >
                      {mode === "light" ? "Light" : mode === "dark" ? "Dark" : "Auto"}
                    </button>
                  ))}
                </div>
                <p className="set-note">
                  Auto follows the desktop’s colour scheme. The dark palette is the default.
                </p>
              </section>

              <section>
                <h3>New windows open in</h3>
                <div className="set-segmented">
                  {(Object.keys(VIEW_LABELS) as ViewMode[]).map((mode) => (
                    <button
                      key={mode}
                      className={s.viewMode === mode ? "active" : ""}
                      onClick={() => s.setViewMode(mode)}
                    >
                      {VIEW_LABELS[mode]}
                    </button>
                  ))}
                </div>

                <label className="set-row" style={{ marginTop: 12 }}>
                  <span className="set-label">Icon size</span>
                  <span className="set-value">{s.iconSize} px</span>
                </label>
                <Slider
                  min={48}
                  max={176}
                  step={4}
                  value={s.iconSize}
                  onChange={s.setIconSize}
                  label="Icon size"
                />
              </section>

              <section>
                <h3>Browsing</h3>
                <Switch
                  label="Open items with a single click"
                  hint="Off: double-click to open, like Finder"
                  checked={s.singleClickOpen}
                  onChange={s.setSingleClickOpen}
                />
                <Switch
                  label="Show hidden files"
                  hint="Files starting with a dot"
                  checked={s.showHidden}
                  onChange={s.setShowHidden}
                />
                <Switch
                  label="Keep folders on top"
                  hint="Off: folders sort together with files"
                  checked={s.foldersOnTop}
                  onChange={s.setFoldersOnTop}
                />
              </section>
            </>
          ) : null}

          {tab === "sidebar" ? (
            <>
              <section>
                <h3>Sections</h3>
                {(
                  [
                    ["favorites", "Favorites"],
                    ["locations", "Locations"],
                    ["tags", "Tags"],
                    ["recent", "Recent"],
                  ] as const
                ).map(([key, label]) => (
                  <Switch
                    key={key}
                    label={label}
                    checked={s.sectionOpen[key] !== false}
                    onChange={() => s.toggleSection(key)}
                  />
                ))}
              </section>

              <section>
                <h3>Width</h3>
                <label className="set-row">
                  <span className="set-label">
                    Sidebar width
                    <span className="set-hint">Drag the window divider to change it</span>
                  </span>
                  <span className="set-value">{s.sidebarWidth} px</span>
                </label>
                <Slider
                  min={170}
                  max={400}
                  step={2}
                  value={s.sidebarWidth}
                  onChange={s.setSidebarWidth}
                  label="Sidebar width"
                />
                <button className="btn" style={{ marginTop: 10 }} onClick={() => s.setSidebarWidth(DEFAULT_PREFS.sidebarWidth)}>
                  Reset to {DEFAULT_PREFS.sidebarWidth} px
                </button>
              </section>

              <section>
                <h3>Custom folders</h3>
                {s.extraFavorites.length === 0 ? (
                  <p className="set-note">
                    Right-click a folder and choose “Add to Sidebar” to pin it here.
                  </p>
                ) : (
                  s.extraFavorites.map((f) => (
                    <div className="set-row" key={f.path}>
                      <span className="set-label">
                        {f.label}
                        <span className="set-hint">{f.path}</span>
                      </span>
                      <button className="btn" onClick={() => s.removeFavorite(f.path)}>
                        Remove
                      </button>
                    </div>
                  ))
                )}
              </section>
            </>
          ) : null}

          {tab === "shortcuts" ? (
            <section>
              <h3>Keyboard</h3>
              <p className="set-note">
                Finder follows GNOME Files (Nautilus) conventions, and keeps the macOS ones too.
              </p>
              <div className="shortcut-list">
                {SHORTCUTS.map(([keys, action]) => (
                  <div className="shortcut" key={keys + action}>
                    <kbd>{keys}</kbd>
                    <span>{action}</span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {tab === "tags" ? (
            <>
              <section>
                <h3>Colour tags</h3>
                <p className="set-note">
                  Tag any file from its context menu or Get Info. Tags are stored per path in
                  <code> ~/.local/state/finder-linux/tags.json</code>.
                </p>
                <div className="tag-list">
                  {TAG_COLORS.map((t) => (
                    <div className="tag-entry" key={t.id}>
                      <span className="tag-dot" style={{ background: t.hex, width: 12, height: 12 }} />
                      <span>{t.label}</span>
                      <span className="set-value">{tagCounts[t.id] ?? 0} tagged</span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          ) : null}

          {tab === "advanced" ? (
            <>
              <section>
                <h3>Runtime</h3>
                <dl className="set-grid">
                  <dt>Shell</dt>
                  <dd>{s.boot?.mode === "tauri" ? "Tauri 2 + WebKitGTK" : "Rust dev bridge (browser)"}</dd>
                  <dt>Core</dt>
                  <dd>finder-core (Rust) · filesystem access</dd>
                  <dt>Home</dt>
                  <dd>{s.boot?.home}</dd>
                  <dt>Volumes</dt>
                  <dd>
                    {s.volumes.length} mounted
                    {rootVolume ? ` · ${formatSize(rootVolume.free)} free` : ""}
                  </dd>
                </dl>
              </section>

              <section>
                <h3>Where settings live</h3>
                <dl className="set-grid">
                  <dt>Interface</dt>
                  <dd>localStorage · finder.prefs.v1</dd>
                  <dt>Tags</dt>
                  <dd>~/.local/state/finder-linux/tags.json</dd>
                  <dt>Recent</dt>
                  <dd>~/.local/state/finder-linux/recent.json</dd>
                </dl>
                <button
                  className="btn"
                  style={{ marginTop: 10 }}
                  onClick={() => {
                    const dir = `${s.boot?.home ?? ""}/.local/state/finder-linux`;
                    close();
                    void s.navigate(dir);
                  }}
                >
                  Show State Folder
                </button>
              </section>

              <section>
                <h3>Devices</h3>
                <Switch
                  label="Connect removable devices automatically"
                  hint="USB drives, SD cards and phones mount when plugged in"
                  checked={s.autoMount}
                  onChange={s.setAutoMount}
                />
                <p className="set-note">
                  Drives mount through udisks2 and phones through GVfs (MTP). Both ask polkit for
                  permission the first time, and both can be disconnected from the sidebar.
                </p>
              </section>

              <section>
                <h3>Reset</h3>
                <p className="set-note">
                  Restores appearance, view mode, icon size, sorting, grouping and sidebar preferences
                  to their defaults. Tags and the file system are untouched.
                </p>
                <button
                  className="btn danger"
                  onClick={() => {
                    s.setDialog({
                      kind: "confirm",
                      title: "Reset all settings?",
                      message: "View, appearance and sidebar preferences return to their defaults.",
                      confirmLabel: "Reset",
                      onConfirm: () => {
                        s.resetSettings();
                        s.toast("Settings reset to defaults", "success");
                      },
                    });
                  }}
                >
                  Reset All Settings…
                </button>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
