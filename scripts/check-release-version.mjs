// Checks that every file that states the app's version agrees, and that a release tag
// names that same version.
//
//   node scripts/check-release-version.mjs           check the files only
//   node scripts/check-release-version.mjs v1.2.3    also check the tag
//
// In GitHub Actions the tag comes from the pushed ref, and the version is written to
// the step's outputs as `version`.

import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFile(path.join(root, file), "utf8");

// Reads `version` from the first table in a TOML file whose `name` matches.
function tomlPackageVersion(text, header, name) {
  for (const block of text.split(`${header}\n`).slice(1)) {
    const table = block.split(/\n\s*\n|\n\[/)[0];
    if (table.match(/^name = "(.*)"$/m)?.[1] === name) {
      return table.match(/^version = "(.*)"$/m)?.[1];
    }
  }
  return undefined;
}

const packageName = "commissioning-workspace";
const versions = {
  "package.json": JSON.parse(await read("package.json")).version,
  "package-lock.json": JSON.parse(await read("package-lock.json")).version,
  "src-tauri/tauri.conf.json": JSON.parse(await read("src-tauri/tauri.conf.json")).version,
  "src-tauri/Cargo.toml": tomlPackageVersion(await read("src-tauri/Cargo.toml"), "[package]", packageName),
  "src-tauri/Cargo.lock": tomlPackageVersion(await read("src-tauri/Cargo.lock"), "[[package]]", packageName),
};

const problems = [];
const version = versions["src-tauri/tauri.conf.json"];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  problems.push(`src-tauri/tauri.conf.json has no plain x.y.z version: ${version}`);
}
for (const [file, fileVersion] of Object.entries(versions)) {
  if (fileVersion !== version) {
    problems.push(`${file} says ${fileVersion ?? "nothing"}, but src-tauri/tauri.conf.json says ${version}.`);
  }
}

const tag =
  process.argv[2] ?? (process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined);
if (tag !== undefined && tag !== `v${version}`) {
  problems.push(`The tag ${tag} does not match the app version ${version}. Tag the release as v${version}.`);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

if (process.env.GITHUB_OUTPUT) {
  await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\n`);
}
console.log(tag ? `Version ${version} matches the tag ${tag}.` : `Version ${version} is the same in every file.`);
