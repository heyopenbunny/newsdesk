#!/usr/bin/env bash
# Install the desktop popup (Electron) and, on GNOME, the panel-icon extension.
#   desktop/install.sh            (Newsdesk server expected at http://127.0.0.1:4600)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$HERE/discover-desk"

( cd "$APP" && npm install --no-audit --no-fund )
# Chromium's sandbox helper must be root-owned and setuid on many distros (Ubuntu 24.04+).
SANDBOX="$APP/node_modules/electron/dist/chrome-sandbox"
if [ -f "$SANDBOX" ] && [ "$(stat -c %U "$SANDBOX")" != root ]; then
  echo "Fixing Electron's sandbox helper (needs sudo):"
  sudo chown root:root "$SANDBOX" && sudo chmod 4755 "$SANDBOX"
fi

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.config/autostart"
ln -sf "$APP/discover-desk" "$HOME/.local/bin/discover-desk"
cat > "$HOME/.local/share/applications/discover-desk.desktop" <<DESK
[Desktop Entry]
Name=Newsdesk
Comment=Personalised news in a phone-sized popup
Exec=$APP/discover-desk --toggle
Icon=$APP/icon.png
Type=Application
Categories=Network;News;
StartupWMClass=discover-desk
DESK
sed -e 's/--toggle/--hidden/' -e '$aX-GNOME-Autostart-enabled=true' \
  "$HOME/.local/share/applications/discover-desk.desktop" > "$HOME/.config/autostart/discover-desk.desktop"

if command -v gnome-extensions >/dev/null; then
  mkdir -p "$HOME/.local/share/gnome-shell/extensions"
  cp -r "$HERE/gnome-extension/newsdesk-tray@local" "$HOME/.local/share/gnome-shell/extensions/"
  echo "GNOME extension installed. Log out and back in, then: gnome-extensions enable newsdesk-tray@local"
fi
echo "Done. Start with: discover-desk"
