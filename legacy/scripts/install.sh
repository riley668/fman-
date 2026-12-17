#!/usr/bin/env bash
# Install Finder for the current user (no root needed).
#   ./scripts/install.sh            build + install to ~/.local
#   ./scripts/install.sh --system   install the RPM with dnf (asks for sudo)
set -euo pipefail
cd "$(dirname "$0")/.."

BIN_NAME="finder-linux"
BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"
ICON_ROOT="$HOME/.local/share/icons/hicolor"

echo "→ building the desktop app…"
if [[ "${1:-}" == "--system" ]]; then
  npx tauri build --bundles rpm
else
  npx tauri build --bundles rpm,deb
fi

RPM=$(ls -t src-tauri/target/release/bundle/rpm/*.rpm | head -1)

if [[ "${1:-}" == "--system" ]]; then
  echo "→ installing $RPM system-wide (sudo will ask for your password)…"
  sudo dnf install -y "$RPM"
  echo "✓ installed system-wide. Launch it from your app launcher, or run: finder-linux"
  exit 0
fi

echo "→ installing to ~/.local…"
mkdir -p "$BIN_DIR" "$APP_DIR" \
  "$ICON_ROOT/32x32/apps" "$ICON_ROOT/128x128/apps" \
  "$ICON_ROOT/256x256/apps" "$ICON_ROOT/512x512/apps"

install -m 755 src-tauri/target/release/"$BIN_NAME" "$BIN_DIR/$BIN_NAME"
install -m 644 src-tauri/icons/32x32.png "$ICON_ROOT/32x32/apps/$BIN_NAME.png"
install -m 644 src-tauri/icons/128x128.png "$ICON_ROOT/128x128/apps/$BIN_NAME.png"
install -m 644 src-tauri/icons/128x128@2x.png "$ICON_ROOT/256x256/apps/$BIN_NAME.png"
install -m 644 src-tauri/icons/icon.png "$ICON_ROOT/512x512/apps/$BIN_NAME.png"

cat > "$APP_DIR/$BIN_NAME.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Finder
GenericName=File Manager
Comment=A macOS Finder-inspired file manager for Linux
Exec=$BIN_DIR/$BIN_NAME %U
Icon=$BIN_NAME
Terminal=false
Categories=Utility;FileManager;System;
MimeType=inode/directory;
Keywords=files;folders;finder;browse;
StartupNotify=true
StartupWMClass=$BIN_NAME
DESKTOP

command -v update-desktop-database >/dev/null && update-desktop-database "$APP_DIR" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "$ICON_ROOT" || true

echo "✓ installed for $USER"
echo "  binary:  $BIN_DIR/$BIN_NAME"
echo "  entry:   $APP_DIR/$BIN_NAME.desktop"
echo "  launcher: search for “Finder”"
echo
echo "  packages (for a system-wide install):"
echo "    rpm: $RPM"
echo "    deb: $(ls -t src-tauri/target/release/bundle/deb/*.deb | head -1)"
