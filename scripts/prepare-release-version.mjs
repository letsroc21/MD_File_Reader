import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

function parseVersion(value) {
  const match = String(value ?? "")
    .trim()
    .replace(/^app-v/i, "")
    .replace(/^v/i, "")
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    return null;
  }
  return match.slice(1).map(Number);
}

function formatVersion(parts) {
  return parts.join(".");
}

function compareVersion(left, right) {
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) {
      return left[i] - right[i];
    }
  }
  return 0;
}

function bumpPatch(parts) {
  return [parts[0], parts[1], parts[2] + 1];
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  const original = readFileSync(path, "utf8");
  const pretty = original.includes("\n  ");
  writeFileSync(path, `${JSON.stringify(value, null, pretty ? 2 : 0)}\n`);
}

function latestReleaseVersion() {
  try {
    const raw = execFileSync(
      "gh",
      ["release", "list", "--limit", "50", "--json", "tagName,isDraft"],
      { encoding: "utf8" },
    );
    const releases = JSON.parse(raw);
    let latest = null;
    for (const release of releases) {
      if (release.isDraft) {
        continue;
      }
      const parsed = parseVersion(release.tagName);
      if (!parsed) {
        continue;
      }
      if (!latest || compareVersion(parsed, latest) > 0) {
        latest = parsed;
      }
    }
    return latest;
  } catch {
    return null;
  }
}

const conf = readJson("src-tauri/tauri.conf.json");
const forced = parseVersion(process.env.RELEASE_VERSION);
const repoVersion = parseVersion(conf.version);
if (!repoVersion) {
  throw new Error(`Invalid app version: ${conf.version}`);
}

const latest = forced ? null : latestReleaseVersion();
const nextParts = forced
  ? forced
  : latest && compareVersion(latest, repoVersion) >= 0
    ? bumpPatch(latest)
    : repoVersion;
const next = formatVersion(nextParts);

conf.version = next;
writeJson("src-tauri/tauri.conf.json", conf);

const pkg = readJson("package.json");
pkg.version = next;
writeJson("package.json", pkg);

const cargo = readFileSync("src-tauri/Cargo.toml", "utf8").replace(
  /^version = "[^"]+"/m,
  `version = "${next}"`,
);
writeFileSync("src-tauri/Cargo.toml", cargo);

if (process.env.GITHUB_OUTPUT) {
  writeFileSync(process.env.GITHUB_OUTPUT, `version=${next}\n`, { flag: "a" });
}

console.log(next);
