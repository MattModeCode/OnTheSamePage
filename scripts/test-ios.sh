#!/usr/bin/env bash
# Tests the iPhone app in a simulator against a stand-in for GitHub (macOS with Xcode only).
#   npm run test:ios [-- <simulator udid>]
# The tests are loaded into the app directly: `xcodebuild test` attaches a debugger, which hangs on a Mac
# without developer mode.
set -euo pipefail
cd "$(dirname "$0")/.."
port="${OTS_FAKE_PORT:-8787}"
simulator="${1:-$(xcrun simctl list devices available -j | node -e '
  const { devices } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const phones = Object.entries(devices).filter(([runtime]) => runtime.includes("iOS")).flatMap(([, list]) => list).filter((device) => device.name.includes("iPhone"));
  const phone = phones.find((device) => device.state === "Booted") ?? phones.at(-1);
  if (!phone) { console.error("Add an iPhone simulator in Xcode first."); process.exit(1); }
  console.log(phone.udid);')}"
work="$(mktemp -d)"
node test/support/fake-github.cjs "${port}" &
github=$!
trap 'kill "${github}"; rm -rf "${work}"' EXIT

xcrun simctl bootstatus "${simulator}" -b > /dev/null &
boot=$!
xcodebuild build-for-testing -quiet -project ios/OnTheSamePage.xcodeproj -scheme OnTheSamePage \
  -destination "id=${simulator}" -derivedDataPath build/ios
wait "${boot}"

app="build/ios/Build/Products/Debug-iphonesimulator/OnTheSamePage.app"
id="$(plutil -extract CFBundleIdentifier raw "${app}/Info.plist")"
developer="$(xcode-select -p)/Platforms/iPhoneSimulator.platform/Developer"
xcrun simctl install "${simulator}" "${app}"
SIMCTL_CHILD_OTS_GITHUB_API="http://localhost:${port}" \
SIMCTL_CHILD_DYLD_INSERT_LIBRARIES="${developer}/usr/lib/libXCTestBundleInject.dylib" \
SIMCTL_CHILD_DYLD_FRAMEWORK_PATH="${developer}/Library/Frameworks" \
SIMCTL_CHILD_DYLD_LIBRARY_PATH="${developer}/usr/lib" \
SIMCTL_CHILD_XCTestBundlePath="$(xcrun simctl get_app_container "${simulator}" "${id}")/PlugIns/OnTheSamePageTests.xctest" \
  perl -e 'alarm 90; exec @ARGV' xcrun simctl launch --console --terminate-running-process "${simulator}" "${id}" > "${work}/log" 2>&1 || true
grep -E "error:|Test Case.*(passed|failed)" "${work}/log" || true
if ! grep -q "Test Suite 'All tests' passed" "${work}/log"; then tail -30 "${work}/log"; echo "iPhone tests failed."; exit 1; fi
echo "iPhone tests passed."
