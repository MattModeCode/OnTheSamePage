#!/usr/bin/env bash
# Rebuilds every icon from scripts/make-icon.swift: the macOS .icns, the Windows .ico, the iPhone icon and the tray marks.
# The results are committed, so this only runs when the logo changes (macOS only).
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
swiftc -O scripts/make-icon.swift -o "${work}/make-icon"
draw() { "${work}/make-icon" "$@"; }

set="${work}/icon.iconset"
mkdir "${set}"
for size in 16 32 128 256 512; do
  draw app "${size}" "${set}/icon_${size}x${size}.png"
  draw app "$((size * 2))" "${set}/icon_${size}x${size}@2x.png"
done
iconutil -c icns "${set}" -o assets/icon.icns

mkdir -p "${work}/ico" assets/tray
for size in 16 24 32 48 64 256; do draw app "${size}" "${work}/ico/${size}.png"; done
node scripts/make-ico.cjs assets/icon.ico "${work}"/ico/{16,24,32,48,64,256}.png

draw app 1024 assets/icon.png
draw ios 1024 ios/OnTheSamePage/Assets.xcassets/AppIcon.appiconset/icon.png
draw template 16 assets/tray/trayTemplate.png
draw template 32 assets/tray/trayTemplate@2x.png
draw app 16 assets/tray/tray-win.png
draw app 32 assets/tray/tray-win@2x.png
echo "Wrote assets/icon.icns, assets/icon.ico, assets/icon.png and assets/tray/"
