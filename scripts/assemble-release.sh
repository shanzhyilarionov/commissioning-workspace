#!/usr/bin/env bash
# Collects the files built by the Windows, Linux, macOS and user manual workflows into one
# folder of release files, with names that need no quoting and one SHA256SUMS for them all.
#
#   bash scripts/assemble-release.sh <downloaded-artifacts> <output-folder> <version>
#
# <downloaded-artifacts> holds one folder per artifact, as actions/download-artifact writes
# them. Each holds its own SHA256SUMS. They are checked first, so a file damaged between the
# build and the release is caught before it is published.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  printf '%s\n' 'Usage: assemble-release.sh <downloaded-artifacts> <output-folder> <version>' >&2
  exit 1
fi
artifacts="$(cd "$1" && pwd)"
output="$2"
version="$3"

for kind in windows linux macos manual; do
  folders=("$artifacts"/*"$kind"*/)
  if [[ ! -d "${folders[0]}" || ${#folders[@]} -ne 1 ]]; then
    printf '%s\n' "Expected exactly one $kind artifact folder in $artifacts." >&2
    exit 1
  fi
  if [[ ! -f "${folders[0]}SHA256SUMS" ]]; then
    printf '%s\n' "The $kind artifact has no SHA256SUMS." >&2
    exit 1
  fi
  printf '%s\n' "Checking the $kind artifact"
  (cd "${folders[0]}" && sha256sum --check SHA256SUMS)
done

rm -rf "$output"
mkdir -p "$output"
output="$(cd "$output" && pwd)"

# Copies the only file matching a find -path pattern to the output folder under a new name.
collect() {
  local name="$1" description="$2" pattern="$3"
  local matches=() file
  while IFS= read -r -d '' file; do
    matches+=("$file")
  done < <(find "$artifacts" -type f -path "$pattern" -print0)
  if [[ ${#matches[@]} -ne 1 ]]; then
    printf '%s\n' "Expected exactly one $description for $version, found ${#matches[@]}." >&2
    exit 1
  fi
  cp "${matches[0]}" "$output/$name"
}

collect "commissioning-workspace_${version}_x64-setup.exe" 'Windows installer' \
  "$artifacts/*windows*/*_${version}_x64-setup.exe"
collect "commissioning-workspace_${version}_amd64.deb" 'Debian package' \
  "$artifacts/*linux*/*_${version}_amd64.deb"
collect "commissioning-workspace_${version}_amd64.AppImage" 'AppImage' \
  "$artifacts/*linux*/*_${version}_amd64.AppImage"
collect "commissioning-workspace_${version}_aarch64.dmg" 'macOS disk image' \
  "$artifacts/*macos*/*_${version}_aarch64.dmg"
collect 'commissioning-workspace-user-manual.pdf' 'user manual' \
  "$artifacts/*manual*/commissioning-workspace-user-manual.pdf"

cd "$output"
sha256sum -- * > SHA256SUMS
printf '%s\n' "Release files for $version:"
ls -l
cat SHA256SUMS
