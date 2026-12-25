#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  printf '%s\n' 'macOS package verification must run on an Apple silicon Mac.' >&2
  exit 1
fi

cd "$(dirname "$0")/.."
shopt -s nullglob
dmgs=(src-tauri/target/release/bundle/dmg/*.dmg)
if [[ ${#dmgs[@]} -ne 1 ]]; then
  printf '%s\n' "Expected exactly one disk image, found ${#dmgs[@]}." >&2
  exit 1
fi
dmg="${dmgs[0]}"

config_value() {
  node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).$1"
}
expected_version="$(config_value version)"
identifier="$(config_value identifier)"
product_name="$(config_value productName)"
if [[ "$(basename "$dmg")" != *"_${expected_version}_aarch64.dmg" ]]; then
  printf '%s\n' "Unexpected disk image name: $(basename "$dmg")" >&2
  exit 1
fi
printf '%s\n' "Disk image: $(basename "$dmg") ($(du -h "$dmg" | cut -f1))"
hdiutil verify "$dmg"

scratch="$(mktemp -d)"
mount_point="$scratch/volume"
app_pid=""
cleanup() {
  if [[ -n "$app_pid" ]] && kill -0 "$app_pid" 2> /dev/null; then
    kill "$app_pid" 2> /dev/null || true
    wait "$app_pid" 2> /dev/null || true
  fi
  if [[ -d "$mount_point" ]]; then
    hdiutil detach "$mount_point" -quiet 2> /dev/null || true
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT

hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mount_point" -quiet

# Chapter 2 of the user manual tells people to drag the app onto the Applications link.
if [[ "$(readlink "$mount_point/Applications")" != /Applications ]]; then
  printf '%s\n' 'The disk image has no Applications link to drag the app onto.' >&2
  exit 1
fi
if [[ ! -d "$mount_point/$product_name.app" ]]; then
  printf '%s\n' "The disk image does not contain $product_name.app." >&2
  exit 1
fi

# Install the way a user does: copy the app out of the disk image, then eject it.
mkdir "$scratch/Applications"
ditto "$mount_point/$product_name.app" "$scratch/Applications/$product_name.app"
hdiutil detach "$mount_point" -quiet
app="$scratch/Applications/$product_name.app"

plist="$app/Contents/Info.plist"
bundle_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")"
bundle_identifier="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")"
executable_name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")"
if [[ "$bundle_version" != "$expected_version" ]]; then
  printf '%s\n' "Bundle version $bundle_version does not match $expected_version." >&2
  exit 1
fi
if [[ "$bundle_identifier" != "$identifier" ]]; then
  printf '%s\n' "Bundle identifier $bundle_identifier does not match $identifier." >&2
  exit 1
fi
executable="$app/Contents/MacOS/$executable_name"
if [[ "$(lipo -archs "$executable")" != *arm64* ]]; then
  printf '%s\n' 'The executable is not built for Apple silicon.' >&2
  exit 1
fi
# The app is not notarized, but Apple silicon refuses to run code without at least an
# ad-hoc signature, so the bundle must still pass a signature check.
codesign --verify --deep --strict "$app"
printf '%s\n' "App: $bundle_identifier $bundle_version ($(lipo -archs "$executable"))"

# Launch with a separate home folder, so the test starts from an empty workspace and
# leaves the real one alone.
home="$scratch/home"
data_dir="$home/Library/Application Support/$identifier"
automatic_backups="$data_dir/backups/automatic"
mkdir -p "$home"
HOME="$home" "$executable" > "$scratch/launch.log" 2>&1 &
app_pid=$!

# The first launch runs an automatic backup on the backend, which reads the
# same database the frontend creates, so a backup proves both share one store.
backups=()
for _ in $(seq 1 120); do
  backups=("$automatic_backups"/*.cwb)
  if [[ ${#backups[@]} -gt 0 ]] || ! kill -0 "$app_pid" 2> /dev/null; then
    break
  fi
  sleep 0.5
done
sleep 5

cat "$scratch/launch.log"
printf '%s\n' 'Files created by the launch:'
find "$home" -type f | sed "s#^$home/##" | sort

if ! kill -0 "$app_pid" 2> /dev/null; then
  wait "$app_pid" || status=$?
  printf '%s\n' "The application exited during startup with status ${status:-0}." >&2
  exit 1
fi
if [[ ! -f "$data_dir/commissioning-workspace.db" ]]; then
  printf '%s\n' "The workspace database was not created in $data_dir." >&2
  exit 1
fi
backups=("$automatic_backups"/*.cwb)
if [[ ${#backups[@]} -ne 1 ]]; then
  printf '%s\n' "Expected exactly one automatic backup after first launch, found ${#backups[@]}." >&2
  exit 1
fi
printf '%s\n' 'Startup smoke test passed.'
