#!/bin/bash
# Makes ET-MOTION.app and the .dmg from the folder tools/build.mjs made (on a Mac, by
# .github/workflows/build.yml):  tools/build_mac.sh <stage folder> <version> <arm64|x64> <out folder>
# The app is signed ad hoc (no paid Apple account): the first time, open it with right-click -> Open
# (or System Settings -> Privacy & Security -> Open Anyway).
set -euo pipefail
STAGE="$1"; VERSION="$2"; ARCH="$3"; OUT="$4"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$OUT/ET-MOTION.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp -R "$STAGE" "$APP/Contents/Resources/app"
cp "$ROOT/assets/et-motion.icns" "$APP/Contents/Resources/et-motion.icns"

# the app's own program: starts the server with the Node.js inside (exit code 3 = start again)
cat > "$APP/Contents/MacOS/ET-MOTION" <<'SH'
#!/bin/bash
APP_DIR="$(cd "$(dirname "$0")/../Resources/app" && pwd)"
LOG="$HOME/Library/Logs/ET-MOTION.log"
mkdir -p "$HOME/Library/Logs"
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
unset ET_MOTION_REUSE_WINDOW
while true; do
  "$APP_DIR/runtime/node" "$APP_DIR/server/main.js" "$@" >>"$LOG" 2>&1
  code=$?
  [ "$code" -eq 3 ] || exit "$code"
  export ET_MOTION_REUSE_WINDOW=1
done
SH
chmod 755 "$APP/Contents/MacOS/ET-MOTION"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>ET-MOTION</string>
  <key>CFBundleDisplayName</key><string>ET-MOTION</string>
  <key>CFBundleIdentifier</key><string>com.tahirjananwar.et-motion</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>ET-MOTION</string>
  <key>CFBundleIconFile</key><string>et-motion</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# every program inside needs a signature on Apple chips: sign the unsigned ones ad hoc, then the app
find "$APP/Contents/Resources/app" -type f \( -perm -u+x -o -name "*.node" -o -name "*.dylib" \) | while read -r f; do
  if file "$f" | grep -q "Mach-O"; then codesign --verify "$f" 2>/dev/null || codesign --force --sign - "$f"; fi
done
codesign --force --sign - "$APP"
codesign --verify --verbose "$APP"

# a quick start: the server must answer (with its own Node.js and FFmpeg)
TMP="$(mktemp -d)"
"$APP/Contents/Resources/app/runtime/node" "$APP/Contents/Resources/app/server/main.js" --no-window --port 7899 --data "$TMP" >"$TMP/log.txt" 2>&1 &
PID=$!
ok=0
for i in $(seq 1 30); do sleep 1; if curl -sf http://127.0.0.1:7899/api/info >/dev/null; then ok=1; break; fi; done
curl -s http://127.0.0.1:7899/api/update || true; echo
kill "$PID" 2>/dev/null || true
cat "$TMP/log.txt"
[ "$ok" = 1 ] || { echo "The server did not start"; exit 1; }
grep -q "ffmpeg-8.0.1" "$TMP/log.txt" || { echo "FFmpeg 8.0.1 inside the app was not used"; exit 1; }

# the dmg: the app and a link to Applications
DMG_DIR="$(mktemp -d)"
cp -R "$APP" "$DMG_DIR/"
ln -s /Applications "$DMG_DIR/Applications"
DMG="$OUT/ET-MOTION-$VERSION-mac-$ARCH.dmg"
rm -f "$DMG"
for i in 1 2 3; do
  if hdiutil create -volname "ET-MOTION" -srcfolder "$DMG_DIR" -ov -format UDZO "$DMG"; then break; fi
  echo "hdiutil failed, trying again"; sleep 5
done
[ -f "$DMG" ] || exit 1
ls -la "$DMG"
