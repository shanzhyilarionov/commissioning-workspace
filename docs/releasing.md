# Releasing

A release is made by pushing a version tag.
The [Release workflow](../.github/workflows/release.yml) then builds, tests and collects every file, and saves them in a draft GitHub release.
Nothing is public until you write the release notes and publish the draft.

## What a release contains

| File | Built on |
| --- | --- |
| `commissioning-workspace_x.y.z_x64-setup.exe` | Windows Server 2025 |
| `commissioning-workspace_x.y.z_aarch64.dmg` | macOS 15, Apple silicon |
| `commissioning-workspace_x.y.z_amd64.deb` | Ubuntu 22.04 |
| `commissioning-workspace_x.y.z_amd64.AppImage` | Ubuntu 22.04 |
| `commissioning-workspace-user-manual.pdf` | Ubuntu 24.04 |
| `SHA256SUMS` | The checksums of all the files above |

Each package is installed or opened and launched on its build machine before it is accepted.
The manual build fails on unwritten chapters, broken links, missing images and any font that is not bundled with the manual.
The manual file name has no version, so `releases/latest/download/commissioning-workspace-user-manual.pdf` always links to the newest manual.

None of the packages are signed by a certificate authority or notarized by Apple.
The macOS app has an ad-hoc signature, so macOS says it cannot verify the app rather than that it is damaged.
The user manual tells users how to open the app the first time on Windows and macOS.

## Make a release

1. Choose the new version, such as `1.2.3`.
   Use plain `x.y.z` versions only.
2. Set the version in these files:
   - `package.json` and `package-lock.json`, with `npm version 1.2.3 --no-git-tag-version`
   - `src-tauri/tauri.conf.json`
   - `src-tauri/Cargo.toml`
   - `src-tauri/Cargo.lock`, by running `cargo check --manifest-path src-tauri/Cargo.toml` after changing `Cargo.toml`
3. Run `node scripts/check-release-version.mjs` to check that every file says the same version.
4. Merge the change into `main` and wait for its checks to pass.
5. Tag the merged commit on `main` and push the tag:

   ```sh
   git switch main
   git pull
   git tag -a v1.2.3 -m "Commissioning Workspace 1.2.3"
   git push origin v1.2.3
   ```

6. Wait for the Release workflow to finish.
   It fails if the tag does not match the version in the files, or if the tagged commit is not on `main`.
7. Open the draft on the repository's Releases page.
   Write the release notes, check the files, and click **Publish release**.

## If the workflow fails

The draft is only created after every package and the manual are built and checked, so a failed run leaves no release behind.
Fix the problem on `main`, then move the tag to the fixed commit and push it again:

```sh
git tag -d v1.2.3
git push origin :refs/tags/v1.2.3
git tag -a v1.2.3 -m "Commissioning Workspace 1.2.3"
git push origin v1.2.3
```

Only move a tag that has never been in a published release.
If a draft already exists for the tag, delete the draft first, because the workflow does not replace an existing release.

## Test the release process

Run the Release workflow by hand from the Actions tab, on any branch.
It does everything except create the release, and keeps the collected files as the `release-files-x.y.z-<commit>` artifact.
A pull request that changes the release workflow or its scripts runs it the same way.
