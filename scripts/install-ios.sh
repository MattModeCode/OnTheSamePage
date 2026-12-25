#!/usr/bin/env bash
# Builds the iPhone app and installs it on a connected iPhone, signed with the Apple ID in Xcode.
# A free Apple ID's install stops opening after 7 days; run this again before then. Tickets stay on the phone.
#   npm run install:ios
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

# Read at build time so it never appears in this public repo.
team="${OTS_IOS_TEAM:-$(node -p 'require("./scripts/build-widget.cjs").teamIdOf("Apple Development")')}"
xcrun devicectl list devices --quiet --timeout 20 --json-output "${work}/devices.json" > /dev/null
phone="$(node -e '
  const { result } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  const phone = result.devices.find(({ hardwareProperties: hardware, connectionProperties: link }) => hardware.deviceType === "iPhone" && link.pairingState === "paired" && link.tunnelState !== "unavailable");
  if (!phone) { console.error("No iPhone found. Connect it with a cable, unlock it and tap Trust."); process.exit(1); }
  console.log(phone.hardwareProperties.udid);' "${work}/devices.json")"

xcodebuild build -quiet -project ios/OnTheSamePage.xcodeproj -scheme OnTheSamePage -configuration Release \
  -destination "id=${phone}" -derivedDataPath build/ios -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  DEVELOPMENT_TEAM="${team}" MARKETING_VERSION="$(node -p 'require("./package.json").version')"
app="build/ios/Build/Products/Release-iphoneos/OnTheSamePage.app"
if ! xcrun devicectl device install app --quiet --timeout 120 --device "${phone}" "${app}" 2> "${work}/error"; then
  cat "${work}/error" >&2
  if grep -q "maximum number of installed apps" "${work}/error"; then
    echo "A free Apple ID allows 3 apps on one iPhone. Delete one of those listed above from the phone, then run this again." >&2
  fi
  exit 1
fi
security cms -D -i "${app}/embedded.mobileprovision" > "${work}/profile.plist" 2> /dev/null
expires="$(plutil -extract ExpirationDate raw "${work}/profile.plist")"
echo "Installed on your iPhone. Run this again before $(node -p 'new Date(process.argv[1]).toLocaleString("en-CA", { dateStyle: "long", timeStyle: "short" })' "${expires}")."
