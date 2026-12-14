// CI check on the tarball `npm pack` produced (prepack = root tsc + plugin
// esbuild bundle), i.e. the artifact that gets published:
//
//   - it ships the CLI and the OpenClaw plugin artifacts, and no source, test,
//     workflow or dependency material;
//   - the three manifests inside it (package.json, openclaw-plugin/package.json,
//     openclaw-plugin/openclaw.plugin.json) carry one version, and it is the
//     version in this checkout's package.json;
//   - the file its package.json installs as the `agent-optimizer` command (its
//     `bin` entry, read from the PACKED manifest) is in the tarball.
//
// The tarball is listed and its three manifests are read out of it to memory.
// Nothing is unpacked to disk, published, installed or executed, so this does
// NOT check what the packed command prints for --version; that is
// tests/pack-version.test.ts, which resolves `bin` from a packed manifest the
// same way and runs it.
//
// Run: node scripts/ci/verify-pack-manifest.mjs <path/to/package.tgz>

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const readJson = (p) => JSON.parse(readFileSync(root + p, "utf8"));
const pkg = readJson("package.json");
const plugin = readJson("openclaw-plugin/package.json");

const BIN_NAME = "agent-optimizer";
const ROOT_MANIFEST = "package.json";
const PLUGIN_MANIFESTS = ["openclaw-plugin/package.json", "openclaw-plugin/openclaw.plugin.json"];

const args = process.argv.slice(2);
assert.equal(args.length, 1, "usage: verify-pack-manifest.mjs <one .tgz>");

const entries = execFileSync("tar", ["-tzf", args[0]], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
const files = new Set(
  entries.map((e) => {
    assert.ok(e.startsWith("package/"), `unexpected tarball entry: ${e}`);
    return e.slice("package/".length);
  }),
);

/** A JSON file from inside the tarball, streamed to memory (tar -O), not unpacked. */
function packedJson(rel) {
  assert.ok(files.has(rel), `tarball is missing ${rel}`);
  const text = execFileSync("tar", ["-xzOf", args[0], `package/${rel}`], { encoding: "utf8" });
  try {
    return JSON.parse(text);
  } catch (err) {
    assert.fail(`packed ${rel} is not valid JSON (${err.message})`);
  }
}

const norm = (p) => p.replace(/^\.\//, "");

// --- The command users install: `bin` as the PACKED manifest declares it ------

const packedRoot = packedJson(ROOT_MANIFEST);
const { bin } = packedRoot;
// String form is one command named after the package; object form maps names.
const binTargets = typeof bin === "string" ? { [BIN_NAME]: bin } : (bin ?? {});
assert.ok(
  typeof binTargets[BIN_NAME] === "string" && binTargets[BIN_NAME],
  `packed package.json has no bin entry for "${BIN_NAME}" (bin is ${JSON.stringify(bin)})`,
);

// --- Shipped artifacts present, nothing else shipped ---------------------------

const required = [
  ROOT_MANIFEST,
  "README.md",
  "LICENSE.md",
  "CHANGELOG.md",
  ...Object.values(binTargets).map(norm),
  ...PLUGIN_MANIFESTS,
  `openclaw-plugin/${norm(plugin.main)}`,
  ...plugin.openclaw.extensions.map((p) => `openclaw-plugin/${norm(p)}`),
];
const missing = [...new Set(required)].filter((f) => !files.has(f));
assert.deepEqual(missing, [], "tarball is missing shipped artifacts");

const forbidden = [...files].filter(
  (f) =>
    /^(src|tests|scripts|skills|docs|\.github|node_modules)\//.test(f) ||
    /^openclaw-plugin\/(src|node_modules)\//.test(f) ||
    /(^|\/)(package-lock\.json|\.env[^/]*|[^/]+\.tgz)$/.test(f) ||
    (/\.ts$/.test(f) && !/\.d\.ts$/.test(f)),
);
assert.deepEqual(forbidden, [], "tarball ships non-artifact files");

// --- One version: this checkout's, in every packed manifest --------------------

const wrongVersions = [];
if (packedRoot.version !== pkg.version) {
  wrongVersions.push(`packed ${ROOT_MANIFEST} is ${JSON.stringify(packedRoot.version)}; this checkout's package.json is "${pkg.version}"`);
}
for (const rel of PLUGIN_MANIFESTS) {
  const { version } = packedJson(rel);
  if (version !== packedRoot.version) {
    wrongVersions.push(`packed ${rel} is ${JSON.stringify(version)}; packed ${ROOT_MANIFEST} is ${JSON.stringify(packedRoot.version)}`);
  }
}
assert.deepEqual(wrongVersions, [], "tarball manifests do not all carry the release version");

console.log(
  `pack manifest ok: ${files.size} files, ${required.length} required artifacts present, ` +
    `v${packedRoot.version} in all 3 manifests, bin ${BIN_NAME} -> ${norm(binTargets[BIN_NAME])}`,
);
