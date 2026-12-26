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
xvfb_pid=""
cleanup() {
  if [[ -n "$xvfb_pid" ]]; then
    kill "$xvfb_pid" 2> /dev/null || true
    wait "$xvfb_pid" 2> /dev/null || true
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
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

start_display() {
  Xvfb -displayfd 3 -screen 0 1280x800x24 -nolisten tcp 3> "$scratch/display" > "$scratch/xvfb.log" 2>&1 &
  xvfb_pid=$!
  for _ in $(seq 1 100); do
    if [[ -s "$scratch/display" ]]; then
      export DISPLAY=":$(cat "$scratch/display")"
      return 0
    fi
    if ! kill -0 "$xvfb_pid" 2> /dev/null; then
      break
    fi
    sleep 0.1
  done
  cat "$scratch/xvfb.log"
  printf '%s\n' 'The virtual display did not start.' >&2
  return 1
}

stop_process_group() {
  local group="$1" ticks=0
  if pgrep -g "$group" > /dev/null; then
    printf '%s\n' 'Stopping processes still running after the app:'
    pgrep -a -g "$group" || true
    pkill -TERM -g "$group" || true
  fi
  while pgrep -g "$group" > /dev/null; do
    if (( ticks == 50 )); then
      pkill -KILL -g "$group" || true
    elif (( ticks == 100 )); then
      printf '%s\n' 'These processes did not stop:' >&2
      pgrep -a -g "$group" >&2 || true
      return 1
    fi
    sleep 0.1
    ticks=$((ticks + 1))
  done
}

verify_launch() {
  local label="$1"
  shift
  local status=0
  mkdir -p "$scratch/$label/data" "$scratch/$label/config" "$scratch/$label/cache" "$scratch/$label-tmp"

  XDG_DATA_HOME="$scratch/$label/data" \
  XDG_CONFIG_HOME="$scratch/$label/config" \
  XDG_CACHE_HOME="$scratch/$label/cache" \
  TMPDIR="$scratch/$label-tmp" \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  APPIMAGE_EXTRACT_AND_RUN=1 \
    timeout --kill-after=5s 15s dbus-run-session -- "$@" > "$scratch/$label.log" 2>&1 &
  local group=$!
  wait "$group" || status=$?
  stop_process_group "$group"

  cat "$scratch/$label.log"
  if [[ "$status" -ne 124 ]]; then
    printf '%s\n' "$label startup failed with exit status $status (expected timeout 124)." >&2
    return 1
  fi

  printf '%s\n' "Files created by the $label launch:"
  find "$scratch/$label" -path '*/EBWebView' -prune -o -type f -print | sed "s#^$scratch/$label/##" | sort

  local backups=("$scratch/$label/data/$identifier/backups/automatic/"*.cwb)
  if [[ ${#backups[@]} -ne 1 ]]; then
    printf '%s\n' "$label did not create exactly one automatic backup on first launch." >&2
    return 1
  fi
  printf '%s\n' "$label startup smoke test passed."
}

start_display
verify_launch deb "$binary"
verify_launch appimage "$(realpath "${appimages[0]}")"
