#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux ]]; then
  printf '%s\n' 'Linux package verification must run on Linux.' >&2
  exit 1
fi

cd "$(dirname "$0")/.."
shopt -s nullglob
debs=(src-tauri/target/release/bundle/deb/*.deb)
appimages=(src-tauri/target/release/bundle/appimage/*.AppImage)
if [[ ${#debs[@]} -ne 1 || ${#appimages[@]} -ne 1 ]]; then
  printf '%s\n' 'Expected exactly one .deb and one AppImage.' >&2
  exit 1
fi

expected_version="$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).version")"
identifier="$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).identifier")"
[[ "$(dpkg-deb --field "${debs[0]}" Version)" == "$expected_version" ]]
[[ "$(dpkg-deb --field "${debs[0]}" Architecture)" == amd64 ]]
dpkg-deb --info "${debs[0]}"

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
dpkg-deb --extract "${debs[0]}" "$scratch/deb"
desktop-file-validate "$scratch"/deb/usr/share/applications/*.desktop
binary="$scratch/deb/usr/bin/commissioning-workspace"
[[ -x "$binary" ]]
file "$binary"
dependencies="$(ldd "$binary")"
printf '%s\n' "$dependencies"
if [[ "$dependencies" == *'not found'* ]]; then
  printf '%s\n' 'The packaged executable has unresolved shared libraries.' >&2
  exit 1
fi

verify_launch() {
  local label="$1"
  shift
  local status=0
  mkdir -p "$scratch/$label/data" "$scratch/$label/config" "$scratch/$label/cache"

  XDG_DATA_HOME="$scratch/$label/data" \
  XDG_CONFIG_HOME="$scratch/$label/config" \
  XDG_CACHE_HOME="$scratch/$label/cache" \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  APPIMAGE_EXTRACT_AND_RUN=1 \
    xvfb-run -a dbus-run-session -- \
      timeout --kill-after=5s 15s "$@" > "$scratch/$label.log" 2>&1 || status=$?

  cat "$scratch/$label.log"
  if [[ "$status" -ne 124 ]]; then
    printf '%s\n' "$label startup failed with exit status $status (expected timeout 124)." >&2
    return 1
  fi

  printf '%s\n' "Files created by the $label launch:"
  find "$scratch/$label" -path '*/EBWebView' -prune -o -type f -print | sed "s#^$scratch/$label/##" | sort

  # The first launch runs an automatic backup on the backend, which reads the
  # same database the frontend creates, so a backup proves both share one store.
  local backups=("$scratch/$label/data/$identifier/backups/automatic/"*.cwb)
  if [[ ${#backups[@]} -ne 1 ]]; then
    printf '%s\n' "$label did not create exactly one automatic backup on first launch." >&2
    return 1
  fi
  printf '%s\n' "$label startup smoke test passed."
}

verify_launch deb "$binary"
verify_launch appimage "$(realpath "${appimages[0]}")"
