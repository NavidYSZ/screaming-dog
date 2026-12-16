#!/usr/bin/env bash
# Baut build/Screaming Dog.app: Swift-Hülle (macos/main.swift) + Node-Server + Vite-Build.
# Node selbst kommt nicht ins Bundle – die App nutzt das installierte (Pfad in Resources/node-path).
set -euo pipefail

APP_NAME="Screaming Dog"
BUNDLE_ID="local.screamingdog.app"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# SD_BUILD_DIR: anderer Zielordner, z. B. für einen Testbau neben einer laufenden App.
BUILD="${SD_BUILD_DIR:-$ROOT/build}"
OUT="$BUILD/$APP_NAME.app"
STAGE="$BUILD/.stage"
APP="$STAGE/$APP_NAME.app"

die() { printf '\nFehler: %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

[[ "$(uname -s)" == Darwin ]] || die "Die Mac-App lässt sich nur unter macOS bauen."
command -v swiftc >/dev/null || die "swiftc fehlt. Bitte Xcode oder die Command Line Tools installieren (xcode-select --install)."
NODE="$(command -v node || true)"
[[ -n "$NODE" ]] || die "node fehlt. Bitte Node.js installieren (z. B. brew install node)."
command -v npm >/dev/null || die "npm fehlt (gehört zu Node.js)."
for tool in sips iconutil codesign; do
  command -v "$tool" >/dev/null || die "$tool fehlt (gehört zu macOS bzw. den Xcode-Werkzeugen)."
done
[[ -d "$ROOT/node_modules" ]] || die "node_modules fehlt. Bitte zuerst „npm ci“ ausführen."

cd "$ROOT"
VERSION="$(node -p 'require("./package.json").version')"

step "Oberfläche bauen (vite build → dist/)"
npm run build

rm -rf "$STAGE"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/app"
RES="$APP/Contents/Resources"
cp "$ROOT/LICENSE" "$ROOT/THIRD_PARTY_NOTICES.md" "$RES/"

step "Swift-Hülle kompilieren"
swiftc -O -swift-version 6 -target "$(uname -m)-apple-macos13.0" \
  -o "$APP/Contents/MacOS/$APP_NAME" "$ROOT/macos/main.swift"

step "Server, shared und dist kopieren"
for dir in server shared dist; do
  cp -R "$ROOT/$dir" "$RES/app/$dir"
done
find "$RES/app" -name .DS_Store -delete
printf '{\n  "private": true,\n  "type": "module",\n  "version": "%s"\n}\n' "$VERSION" >"$RES/app/package.json"

step "Laufzeit-Abhängigkeiten aus package-lock.json übernehmen"
# Alle Pakete, die npm bei --omit=dev installieren würde, aus dem lokalen node_modules kopieren:
# offline, und durch die Versionsprüfung genau der Stand der Lockdatei.
node - "$ROOT" "$RES/app" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const [root, dest] = process.argv.slice(2);
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
let count = 0;
for (const [key, meta] of Object.entries(lock.packages)) {
  if (!key.startsWith('node_modules/') || meta.dev || meta.link) continue;
  const src = path.join(root, key);
  if (!fs.existsSync(src)) {
    if (meta.optional) continue; // optionales Paket für eine andere Plattform
    throw new Error(`${key} fehlt in node_modules – bitte „npm ci“ ausführen.`);
  }
  const installed = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).version;
  if (installed !== meta.version) {
    throw new Error(`${key}: installiert ${installed}, package-lock.json verlangt ${meta.version} – bitte „npm ci“ ausführen.`);
  }
  // Verschachtelte node_modules kommen als eigene Einträge der Lockdatei.
  fs.cpSync(src, path.join(dest, key), {
    recursive: true,
    filter: (p) => !path.relative(src, p).split(path.sep).includes('node_modules'),
  });
  count++;
}
console.log(`${count} Pakete übernommen.`);
JS

step "Icon erzeugen"
ICONSET="$STAGE/AppIcon.iconset"
mkdir -p "$ICONSET"
sips -s format png "$ROOT/macos/icon.svg" --out "$STAGE/icon-1024.png" >/dev/null
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$STAGE/icon-1024.png" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$STAGE/icon-1024.png" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$RES/AppIcon.icns"

step "Info.plist und node-path schreiben"
printf '%s\n' "$NODE" >"$RES/node-path"
cat >"$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>de</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleExecutable</key><string>$APP_NAME</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist" >/dev/null

step "Ad-hoc signieren"
xattr -cr "$APP"
codesign --force --deep -s - "$APP"

rm -rf "$OUT"
mv "$APP" "$OUT"
rm -rf "$STAGE"

printf '\nFertig: %s (%s, Node: %s)\n' "$OUT" "$(du -sh "$OUT" | cut -f1 | tr -d ' ')" "$NODE"
