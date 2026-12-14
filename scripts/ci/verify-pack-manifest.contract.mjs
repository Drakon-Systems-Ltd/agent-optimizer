// Contract for scripts/ci/verify-pack-manifest.mjs, the check CI and the npm
// publish workflow run on the tarball `npm pack` produced.
//
// Each case runs the real script as a child process on a throwaway .tgz built
// here with tar: this repo's three manifests plus stub files at every path the
// script requires. One tarball is consistent; every other case changes exactly
// one thing and expects the script to refuse it. The bin target is read from
// the fixture's own package.json (string or map form), never assumed to be
// dist/cli.js. Nothing is built, packed with npm, installed or executed, so
// this needs no `npm run build`.
//
// Named *.contract.mjs so Vitest's default glob (**/*.test.*) does not collect
// this node:test file.
//
// Run: node --test scripts/ci/verify-pack-manifest.contract.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..", "..");
const SCRIPT = join(here, "verify-pack-manifest.mjs");

const readRepoJson = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), "utf8"));
const rootManifest = readRepoJson("package.json");
const pluginPackage = readRepoJson("openclaw-plugin/package.json");
const pluginManifest = readRepoJson("openclaw-plugin/openclaw.plugin.json");

const RELEASE = rootManifest.version;
const OTHER = "9.9.9-fixture";
const norm = (p) => p.replace(/^\.\//, "");
/** The file a manifest installs as `agent-optimizer`: `bin` itself when a string, else its entry in the map. */
const binTarget = ({ bin }) => norm(typeof bin === "string" ? bin : bin["agent-optimizer"]);
const BIN = binTarget(rootManifest);
/** A path no fixture ships, whatever the bin target is called. */
const NOT_SHIPPED = `${BIN}.not-shipped.js`;
const json = (value) => JSON.stringify(value, null, 2);

/** The consistent tarball's contents for a root manifest: path inside package/ -> file text. */
const baseFiles = (manifest) => ({
  "package.json": json(manifest),
  "README.md": "# Fixture\n",
  "LICENSE.md": "Fixture licence.\n",
  "CHANGELOG.md": "# Changelog\n",
  [binTarget(manifest)]: "#!/usr/bin/env node\n",
  "openclaw-plugin/package.json": json(pluginPackage),
  "openclaw-plugin/openclaw.plugin.json": json(pluginManifest),
  [`openclaw-plugin/${norm(pluginPackage.main)}`]: "export default {};\n",
  ...Object.fromEntries(pluginPackage.openclaw.extensions.map((p) => [`openclaw-plugin/${norm(p)}`, "export default {};\n"])),
});

const fixtureDirs = [];
after(() => {
  for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * Build a .tgz from the consistent contents with `files` overriding them (null
 * leaves a file out) and run the script on it. `manifest` stands in for the
 * checkout's package.json the contents are derived from.
 */
function verify(files = {}, manifest = rootManifest) {
  const dir = mkdtempSync(join(tmpdir(), "verify-pack-manifest-"));
  fixtureDirs.push(dir);
  const members = [];
  for (const [rel, text] of Object.entries({ ...baseFiles(manifest), ...files })) {
    if (text === null) continue;
    const member = join("package", rel);
    mkdirSync(dirname(join(dir, member)), { recursive: true });
    writeFileSync(join(dir, member), text);
    members.push(member);
  }
  // Files only, as npm packs them: no directory entries.
  const tgz = join(dir, "fixture.tgz");
  const tar = spawnSync("tar", ["-czf", tgz, "-C", dir, ...members], { encoding: "utf8" });
  assert.equal(tar.status, 0, tar.stderr);
  const r = spawnSync(process.execPath, [SCRIPT, tgz], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function assertRefused(r, pattern) {
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}\n${r.stdout}${r.stderr}`);
  assert.equal(r.stdout, "", "a refused tarball must not print the ok line");
  assert.match(r.stderr, pattern);
}

test("a tarball with every artifact, one version and its bin target passes", () => {
  const r = verify();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^pack manifest ok: /);
  assert.ok(r.stdout.endsWith(` v${RELEASE} in all 3 manifests, bin agent-optimizer -> ${BIN}\n`), r.stdout);
});

test("fixtures follow a checkout whose bin is a string or names another file", () => {
  for (const bin of ["./dist/main.js", "dist/main.js", { "agent-optimizer": "./bin/run.mjs" }]) {
    const moved = { ...rootManifest, bin };
    const target = binTarget(moved);
    const r = verify({}, moved);
    assert.equal(r.status, 0, `${JSON.stringify(bin)}: ${r.stderr}`);
    assert.ok(r.stdout.endsWith(`bin agent-optimizer -> ${target}\n`), r.stdout);
    // The control still bites: without that file, and only that file, it is refused.
    const without = verify({ [target]: null }, moved);
    assertRefused(without, /tarball is missing shipped artifacts/);
    assert.ok(without.stderr.includes(target), without.stderr);
  }
});

test("a packed root package.json at another version is refused", () => {
  // The plugin manifests still carry the checkout's version, so all three
  // disagreements are listed.
  const r = verify({ "package.json": json({ ...rootManifest, version: OTHER }) });
  assertRefused(r, /tarball manifests do not all carry the release version/);
  assert.ok(r.stderr.includes(`packed package.json is "${OTHER}"; this checkout's package.json is "${RELEASE}"`), r.stderr);
  assert.ok(r.stderr.includes(`packed openclaw-plugin/package.json is "${RELEASE}"; packed package.json is "${OTHER}"`), r.stderr);
});

test("a packed openclaw-plugin/package.json at another version is refused", () => {
  const r = verify({ "openclaw-plugin/package.json": json({ ...pluginPackage, version: OTHER }) });
  assertRefused(r, /tarball manifests do not all carry the release version/);
  assert.ok(r.stderr.includes(`packed openclaw-plugin/package.json is "${OTHER}"; packed package.json is "${RELEASE}"`), r.stderr);
  assert.ok(!r.stderr.includes("packed openclaw-plugin/openclaw.plugin.json is"), r.stderr);
});

test("a packed openclaw-plugin/openclaw.plugin.json at another version, or with none, is refused", () => {
  const other = verify({ "openclaw-plugin/openclaw.plugin.json": json({ ...pluginManifest, version: OTHER }) });
  assertRefused(other, /tarball manifests do not all carry the release version/);
  assert.ok(other.stderr.includes(`packed openclaw-plugin/openclaw.plugin.json is "${OTHER}"; packed package.json is "${RELEASE}"`), other.stderr);

  const { version: _dropped, ...unversioned } = pluginManifest;
  const none = verify({ "openclaw-plugin/openclaw.plugin.json": json(unversioned) });
  assertRefused(none, /tarball manifests do not all carry the release version/);
  assert.ok(none.stderr.includes(`packed openclaw-plugin/openclaw.plugin.json is undefined; packed package.json is "${RELEASE}"`), none.stderr);
});

test("a packed bin that points at a file the tarball does not ship is refused", () => {
  // The checkout's own target is still there: the PACKED manifest's bin is what is checked.
  const r = verify({ "package.json": json({ ...rootManifest, bin: { "agent-optimizer": `./${NOT_SHIPPED}` } }) });
  assertRefused(r, /tarball is missing shipped artifacts/);
  assert.ok(r.stderr.includes(NOT_SHIPPED), r.stderr);
});

test("a packed manifest with no agent-optimizer bin entry is refused", () => {
  for (const bin of [{ "something-else": BIN }, {}, undefined, null, ""]) {
    const r = verify({ "package.json": json({ ...rootManifest, bin }) });
    assertRefused(r, /packed package\.json has no bin entry for "agent-optimizer"/);
  }
});

test("the string form of bin is followed too", () => {
  const present = verify({ "package.json": json({ ...rootManifest, bin: `./${BIN}` }) });
  assert.equal(present.status, 0, present.stderr);
  const absent = verify({ "package.json": json({ ...rootManifest, bin: NOT_SHIPPED }) });
  assertRefused(absent, /tarball is missing shipped artifacts/);
});

test("a packed manifest that is not JSON is refused", () => {
  const r = verify({ "openclaw-plugin/package.json": "{ not json" });
  assertRefused(r, /packed openclaw-plugin\/package\.json is not valid JSON/);
});

test("a missing artifact or a shipped source file is still refused", () => {
  assertRefused(verify({ "README.md": null }), /tarball is missing shipped artifacts/);
  assertRefused(verify({ "openclaw-plugin/openclaw.plugin.json": null }), /tarball is missing shipped artifacts/);
  assertRefused(verify({ "src/cli.ts": "export {};\n" }), /tarball ships non-artifact files/);
});
