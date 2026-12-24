#!/usr/bin/env bash
# Build dist/newsdesk_<version>_amd64.deb — server, bundled Node runtime, desktop popup (Electron)
# and the GNOME panel extension. Everything is assembled from the repo's tracked files and
# lockfiles in a clean staging dir, so nothing from a local working copy (data/, logs, configs,
# node_modules) can end up in the package.
#   packaging/build-deb.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VERSION=$(node -p "require('./package.json').version")
NODE_VERSION=${NODE_VERSION:-v22.21.1}            # bundled runtime (fastify 5 needs Node ≥ 20)
ARCH=amd64
PKG=newsdesk_${VERSION}_${ARCH}
BUILD="$ROOT/build"
STAGE="$BUILD/$PKG"
OPT="$STAGE/opt/newsdesk"
rm -rf "$STAGE"; mkdir -p "$OPT" "$ROOT/dist"

echo "▸ app (tracked files only)"
mkdir -p "$OPT/app"
git ls-files -z -- src public feeds scripts start.sh stop.sh package.json package-lock.json README.md LICENSE \
  | xargs -0 -I{} cp --parents {} "$OPT/app/"
( cd "$OPT/app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null )
# onnxruntime-node ships binaries for every OS/arch; keep linux/x64 (CPU) only. The folder is
# napi-v3 or napi-v6 depending on the version, so match any (an exact name silently kept 170 MB).
for ORT in "$OPT"/app/node_modules/onnxruntime-node/bin/napi-v*; do
  [ -d "$ORT" ] || continue
  find "$ORT" -mindepth 1 -maxdepth 1 ! -name linux -exec rm -rf {} +
  find "$ORT/linux" -mindepth 1 -maxdepth 1 ! -name x64 -exec rm -rf {} +
  rm -f "$ORT"/linux/x64/libonnxruntime_providers_{cuda,tensorrt}*.so* 2>/dev/null || true
  # The binding loads libonnxruntime.so.1 (its SONAME); the versioned copy next to it is unused.
  rm -f "$ORT"/linux/x64/libonnxruntime.so.1.*
done
# The browser build of ONNX Runtime and transformers' browser bundles are never loaded by Node.
rm -rf "$OPT/app/node_modules/onnxruntime-web"
find "$OPT/app/node_modules/@huggingface/transformers/dist" -type f \( -name '*.map' -o -name 'ort-wasm*' -o -name 'transformers.js' -o -name 'transformers.min.js' \) -delete
# sharp (image lib pulled in by transformers) only needs its linux-x64 build.
find "$OPT/app/node_modules/@img" -mindepth 1 -maxdepth 1 ! -name '*linux-x64*' ! -name colour -exec rm -rf {} + 2>/dev/null || true

echo "▸ Node runtime $NODE_VERSION (checksum-verified)"
NODE_TGZ="node-$NODE_VERSION-linux-x64.tar.xz"
mkdir -p "$BUILD/cache"
if [ ! -f "$BUILD/cache/$NODE_TGZ" ]; then
  curl -fsSL -o "$BUILD/cache/$NODE_TGZ" "https://nodejs.org/dist/$NODE_VERSION/$NODE_TGZ"
  curl -fsSL -o "$BUILD/cache/SHASUMS256-$NODE_VERSION.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
fi
( cd "$BUILD/cache" && grep " $NODE_TGZ\$" "SHASUMS256-$NODE_VERSION.txt" | sha256sum -c - >/dev/null )
mkdir -p "$OPT/node/bin"
tar -xJf "$BUILD/cache/$NODE_TGZ" -C "$BUILD/cache"
cp "$BUILD/cache/node-$NODE_VERSION-linux-x64/bin/node" "$OPT/node/bin/node"
cp "$BUILD/cache/node-$NODE_VERSION-linux-x64/LICENSE" "$OPT/node/LICENSE"

echo "▸ desktop popup (Electron)"
mkdir -p "$OPT/desktop/app"
git ls-files -z -- desktop/discover-desk | xargs -0 -I{} cp {} "$OPT/desktop/app/"
rm -f "$OPT/desktop/app/discover-desk"           # dev launcher; the package has its own
( cd "$OPT/desktop/app" && npm ci --ignore-scripts --no-audit --no-fund >/dev/null && node node_modules/electron/install.js )
mv "$OPT/desktop/app/node_modules/electron/dist" "$OPT/desktop/electron"
# Chromium's UI strings: the popup has its own UI; keep English and Hindi.
find "$OPT/desktop/electron/locales" -name '*.pak' ! -name 'en-US.pak' ! -name 'hi.pak' -delete
rm -rf "$OPT/desktop/app/node_modules" "$OPT/desktop/app/package-lock.json"
chmod 4755 "$OPT/desktop/electron/chrome-sandbox"

echo "▸ launchers, menu entry, GNOME extension"
mkdir -p "$STAGE/usr/bin" "$STAGE/usr/share/applications" "$STAGE/usr/share/pixmaps" "$STAGE/usr/share/gnome-shell/extensions"
cat > "$STAGE/usr/bin/newsdesk" <<'EOF'
#!/bin/sh
# newsdesk start | stop | status | open | train | notify-check
export NEWSDESK_DATA="${NEWSDESK_DATA:-${XDG_DATA_HOME:-$HOME/.local/share}/newsdesk}"
export NODE=/opt/newsdesk/node/bin/node
cd /opt/newsdesk/app || exit 1
case "${1:-start}" in
  start)  exec ./start.sh ;;
  stop)   exec ./stop.sh ;;
  status) "$NODE" -e "fetch('http://127.0.0.1:4600/api/stats').then(r=>r.json()).then(s=>console.log(s)).catch(()=>{console.log('not running');process.exit(1)})" ;;
  open)   exec xdg-open http://127.0.0.1:4600/ ;;
  train)  exec "$NODE" scripts/train-ranker.mjs ;;
  notify-check) exec "$NODE" scripts/notify-check.mjs ;;
  *) echo "usage: newsdesk [start|stop|status|open|train|notify-check]"; exit 2 ;;
esac
EOF
cat > "$STAGE/usr/bin/discover-desk" <<'EOF'
#!/bin/sh
# Newsdesk desktop popup. A second launch toggles it (--toggle | --show | --hide | --hidden).
exec /opt/newsdesk/desktop/electron/electron --ozone-platform=x11 /opt/newsdesk/desktop/app "$@"
EOF
chmod 755 "$STAGE/usr/bin/newsdesk" "$STAGE/usr/bin/discover-desk"
cp desktop/discover-desk/icon.png "$STAGE/usr/share/pixmaps/newsdesk.png"
cat > "$STAGE/usr/share/applications/newsdesk.desktop" <<'EOF'
[Desktop Entry]
Name=Newsdesk
Comment=Personalised news in a phone-sized popup
Exec=discover-desk --toggle
Icon=newsdesk
Type=Application
Categories=Network;News;
StartupWMClass=discover-desk
EOF
cp -r desktop/gnome-extension/newsdesk-tray@local "$STAGE/usr/share/gnome-shell/extensions/"
sed -i "s#GLib.build_filenamev(\[GLib.get_home_dir(), '.local', 'bin', 'discover-desk'\])#'/usr/bin/discover-desk'#" \
  "$STAGE/usr/share/gnome-shell/extensions/newsdesk-tray@local/extension.js"

echo "▸ auto-update helper + polkit rule"
mkdir -p "$OPT/bin" "$OPT/libexec" "$STAGE/usr/share/polkit-1/actions"
cp packaging/update/newsdesk-update.mjs "$OPT/libexec/"
cat > "$OPT/bin/newsdesk-update" <<'EOF2'
#!/bin/sh
# Installs the newest Newsdesk release (run by the popup through pkexec; see the polkit rule).
exec /opt/newsdesk/node/bin/node /opt/newsdesk/libexec/newsdesk-update.mjs "$@"
EOF2
chmod 755 "$OPT/bin/newsdesk-update"
cp packaging/update/io.github.newsdesk_oss.newsdesk.update.policy "$STAGE/usr/share/polkit-1/actions/"

# Normalise permissions (the build machine's umask must not leak into the package).
chmod -R u=rwX,go=rX "$STAGE/opt" "$STAGE/usr"
chmod 4755 "$OPT/desktop/electron/chrome-sandbox"

echo "▸ control files"
mkdir -p "$STAGE/DEBIAN" "$STAGE/usr/share/doc/newsdesk"
cp LICENSE "$STAGE/usr/share/doc/newsdesk/copyright"
SIZE=$(du -sk "$STAGE" --exclude=DEBIAN | cut -f1)
cat > "$STAGE/DEBIAN/control" <<EOF
Package: newsdesk
Version: $VERSION
Section: web
Priority: optional
Architecture: $ARCH
Installed-Size: $SIZE
Maintainer: Newsdesk contributors <372192527+newsdesk-oss@users.noreply.github.com>
Homepage: https://github.com/newsdesk-oss/newsdesk
Depends: postgresql-16-pgvector | postgresql-17-pgvector | postgresql-18-pgvector | postgresql-15-pgvector | postgresql-14-pgvector,
 libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1, libxss1, libxtst6, libnotify4, xdg-utils
Recommends: gnome-shell
Description: Personalised English + Hindi news feed that learns from what you read
 Newsdesk collects 200 worldwide English and Hindi RSS feeds, groups the same
 story across outlets and languages, and ranks a Days-style feed for each user
 from what they read, how long they read it, and what they hide. Includes a
 phone-sized desktop popup and a GNOME panel icon.
EOF
cat > "$STAGE/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
# Chromium's sandbox helper must be root-owned and setuid.
chown root:root /opt/newsdesk/desktop/electron/chrome-sandbox
chmod 4755 /opt/newsdesk/desktop/electron/chrome-sandbox
command -v update-desktop-database >/dev/null && update-desktop-database -q /usr/share/applications || true
cat <<MSG

Newsdesk installed.
  newsdesk start            start the feed (first start creates ~/.local/share/newsdesk and
                            downloads the ~120 MB embedding model)
  Newsdesk (app menu)       desktop popup
  GNOME panel icon          switched on automatically the first time you open Newsdesk;
                            log out and back in once to load it (left-click opens the feed)
  Start at login, updates   on by default; new releases install by themselves (no password)
                            while the popup is hidden — switch off with "Install updates
                            automatically" in the panel menu
MSG
EOF
chmod 755 "$STAGE/DEBIAN/postinst"

echo "▸ dpkg-deb"
dpkg-deb --build --root-owner-group -Zxz "$STAGE" "$ROOT/dist/$PKG.deb" >/dev/null
ls -lh "$ROOT/dist/$PKG.deb"
