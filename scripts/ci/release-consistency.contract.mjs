// Contract for scripts/ci/release-consistency.mjs, the CI gate that keeps
// release metadata (manifest versions, CHANGELOG section, README test count,
// "Current to" versions) in step with reality.
//
// Each case runs the real script as a child process against a throwaway
// fixture root: fake manifests, CHANGELOG, README, SKILL.md, built constant
// modules and a Vitest JSON report. One fixture is consistent; every other
// case breaks exactly one thing and expects exit 1 with the message that says
// what to change. The last case runs the script against THIS repo with a
// synthetic report, pinning the real files' format (needs `npm run build`
// first, like the gate itself; CI builds before this runs).
//
// Named *.contract.mjs, like scripts/docs-contract/, so Vitest's default glob
// (**/*.test.*) does not collect this node:test file — it must not change the
// test count it helps police.
//
// Run: node --test scripts/ci/release-consistency.contract.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..", "..");
const SCRIPT = join(here, "release-consistency.mjs");

const VERSION = "1.2.3";
const OPENCLAW = "2030.1.2";
const HERMES = "0.99.1";
const TESTS = 42;

const README = `# Fixture

[![tests](https://img.shields.io/badge/tests-${TESTS}-brightgreen)](https://example.invalid)

**Summary.** Auditor modules, ${TESTS} tests, 25 optimize dimensions. Current to OpenClaw v${OPENCLAW} and Hermes Agent ${HERMES}.
`;
const SKILL = `# Skill

Current to OpenClaw v${OPENCLAW} and Hermes Agent ${HERMES} (named profiles audited too).
`;
const CHANGELOG = `# Changelog

## [Unreleased]

## [${VERSION}]

- Something.

## [1.2.2] - 2030-01-01
`;
const GREEN_REPORT = { numTotalTests: TESTS, numPassedTests: TESTS, numFailedTests: 0, numFailedTestSuites: 0, success: true };

const OPENCLAW_DIST = "dist/auditors/openclaw/security-advisories.js";
const HERMES_DIST = "dist/auditors/hermes/config-version.js";

/** The consistent fixture tree: relative path -> file text. */
const baseFiles = () => ({
  "package.json": JSON.stringify({ name: "fixture", version: VERSION, type: "module" }),
  "openclaw-plugin/package.json": JSON.stringify({ name: "fixture-plugin", version: VERSION }),
  "openclaw-plugin/openclaw.plugin.json": JSON.stringify({ id: "fixture", version: VERSION }),
  "CHANGELOG.md": CHANGELOG,
  "README.md": README,
  "skills/agent-optimizer/SKILL.md": SKILL,
  [OPENCLAW_DIST]: `export const ADVISORY_TABLE_CURRENT = ${JSON.stringify(OPENCLAW)};\n`,
  [HERMES_DIST]: `export const HERMES_AGENT_CURRENT = ${JSON.stringify(HERMES)};\n`,
});

const fixtureDirs = [];
after(() => {
  for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * Run the gate against a fixture root. `files` overrides the consistent tree
 * (null deletes a file); `report` overrides fields of the green Vitest report.
 */
function check({ files = {}, report = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "release-consistency-"));
  fixtureDirs.push(dir);
  for (const [rel, text] of Object.entries({ ...baseFiles(), ...files })) {
    if (text === null) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const reportPath = join(dir, "vitest.json");
  writeFileSync(reportPath, JSON.stringify({ ...GREEN_REPORT, ...report }));
  return run(["--vitest-json", reportPath, "--root", dir]);
}

function run(argv) {
  const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Exit 1, exactly one problem reported, and it matches `pattern`. */
function assertSingleFailure(r, pattern) {
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^release consistency: 1 problem$/m);
  assert.match(r.stderr, pattern);
}

test("a consistent release passes", () => {
  const r = check();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^release consistency ok: v1\\.2\\.3 .*README says ${TESTS} tests \\(vitest ran ${TESTS}\\)`));
  assert.equal(r.stderr, "");
});

test("a dated CHANGELOG heading counts", () => {
  const r = check({ files: { "CHANGELOG.md": `## [Unreleased]\n\n## [${VERSION}] - 2030-02-03\n` } });
  assert.equal(r.status, 0, r.stderr);
});

test("CHANGELOG without a section for this version fails", () => {
  // Neighbouring versions, a longer version with the same prefix and a deeper
  // heading level are not this version's section.
  const r = check({ files: { "CHANGELOG.md": `## [Unreleased]\n\n## [1.2.30]\n\n### [${VERSION}]\n\n## [1.2.2]\n` } });
  assertSingleFailure(r, /CHANGELOG\.md has no "## \[1\.2\.3\]" section heading .* Add a "## \[1\.2\.3\]" heading/);
});

test("CHANGELOG with only [Unreleased] fails", () => {
  const r = check({ files: { "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n- Something.\n" } });
  assertSingleFailure(r, /CHANGELOG\.md has no "## \[1\.2\.3\]" section heading .*\[Unreleased\] does not count/);
});

test("a wrong badge count fails and names the badge line", () => {
  const r = check({ files: { "README.md": README.replace(`tests-${TESTS}-`, "tests-37-") } });
  assertSingleFailure(r, /README\.md says 37 tests \(badge line 3\); vitest ran 42\. Update both the badge and the summary line\./);
});

test("a wrong summary count fails and names the summary line", () => {
  const r = check({ files: { "README.md": README.replace(`${TESTS} tests`, "37 tests") } });
  assertSingleFailure(r, /README\.md says 37 tests \(summary line 5\); vitest ran 42\. Update both the badge and the summary line\./);
});

test("a missing badge fails instead of passing silently", () => {
  const r = check({ files: { "README.md": README.replace(/^\[!\[tests\].*\n/m, "") } });
  assertSingleFailure(r, /README\.md has no shields test-count badge .* Restore it with tests-42-\./);
});

test("a missing summary count fails instead of passing silently", () => {
  const r = check({ files: { "README.md": README.replace(`${TESTS} tests, `, "") } });
  assertSingleFailure(r, /README\.md has no "<N> tests" in its summary line\. Restore it as "42 tests"\./);
});

test("failed tests in the Vitest report fail the gate", () => {
  const r = check({ report: { numPassedTests: TESTS - 2, numFailedTests: 2, numFailedTestSuites: 1, success: false } });
  assertSingleFailure(r, /is not green: 2 failed tests, 1 failed suites, success false\. Fix the failing tests/);
});

test("a report with zero tests fails the gate", () => {
  const r = check({ report: { numTotalTests: 0, numPassedTests: 0 } });
  assertSingleFailure(r, /has numTotalTests 0 — an empty or broken report/);
});

test("a missing or non-JSON Vitest report fails the gate", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-consistency-"));
  fixtureDirs.push(dir);
  const r = run(["--vitest-json", join(dir, "absent.json"), "--root", repoRoot]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Vitest JSON report .*absent\.json could not be read .* Produce it with: npx vitest run --reporter=default --reporter=json/);
});

test("OpenClaw version drift in README fails", () => {
  const r = check({ files: { "README.md": README.replace(`OpenClaw v${OPENCLAW}`, "OpenClaw v2030.1.1") } });
  assertSingleFailure(
    r,
    /README\.md line 5 says "OpenClaw v2030\.1\.1"; ADVISORY_TABLE_CURRENT in src\/auditors\/openclaw\/security-advisories\.ts is "2030\.1\.2"\. Change the line to "OpenClaw v2030\.1\.2"/,
  );
});

test("Hermes version drift in SKILL.md fails", () => {
  const r = check({ files: { "skills/agent-optimizer/SKILL.md": SKILL.replace(`Hermes Agent ${HERMES}`, "Hermes Agent 0.99.10") } });
  assertSingleFailure(
    r,
    /skills\/agent-optimizer\/SKILL\.md line 3 says "Hermes Agent 0\.99\.10"; HERMES_AGENT_CURRENT in src\/auditors\/hermes\/config-version\.ts is "0\.99\.1"\. Change the line to "Hermes Agent 0\.99\.1"/,
  );
});

test("a missing Current-to line fails, in either file", () => {
  const skill = check({ files: { "skills/agent-optimizer/SKILL.md": "# Skill\n\nNo coverage statement.\n" } });
  assertSingleFailure(
    skill,
    /skills\/agent-optimizer\/SKILL\.md has no "Current to OpenClaw v<A> and Hermes Agent <B>" line\. Add: "Current to OpenClaw v2030\.1\.2 and Hermes Agent 0\.99\.1\."/,
  );
  const readme = check({ files: { "README.md": README.replace(/ Current to .*\./, "") } });
  assertSingleFailure(readme, /README\.md has no "Current to OpenClaw v<A> and Hermes Agent <B>" line/);
});

test("a plugin manifest version mismatch fails, for either manifest", () => {
  const pkg = check({ files: { "openclaw-plugin/package.json": JSON.stringify({ version: "1.2.2" }) } });
  assertSingleFailure(pkg, /openclaw-plugin\/package\.json version is "1\.2\.2"; package\.json is "1\.2\.3"\. Set it to "1\.2\.3"\./);
  const manifest = check({ files: { "openclaw-plugin/openclaw.plugin.json": JSON.stringify({ id: "fixture" }) } });
  assertSingleFailure(manifest, /openclaw-plugin\/openclaw\.plugin\.json version is undefined; package\.json is "1\.2\.3"/);
});

test("missing dist fails with a build hint", () => {
  const r = check({ files: { [OPENCLAW_DIST]: null, [HERMES_DIST]: null } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^release consistency: 2 problems$/m);
  assert.match(r.stderr, /dist\/auditors\/openclaw\/security-advisories\.js not found under .* run "npm run build" first/);
  assert.match(r.stderr, /dist\/auditors\/hermes\/config-version\.js not found under .* run "npm run build" first/);
});

test("a built module without the constant fails rather than skipping the check", () => {
  const r = check({ files: { [HERMES_DIST]: "export const HERMES_LATEST_CONFIG_VERSION = 56;\n" } });
  assertSingleFailure(r, /dist\/auditors\/hermes\/config-version\.js does not export HERMES_AGENT_CURRENT as a non-empty string/);
});

test("every problem is reported, not just the first", () => {
  const r = check({
    files: {
      "CHANGELOG.md": "## [Unreleased]\n",
      "README.md": README.replace(`tests-${TESTS}-`, "tests-37-"),
      "openclaw-plugin/package.json": JSON.stringify({ version: "1.2.2" }),
    },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^release consistency: 3 problems$/m);
  assert.match(r.stderr, /openclaw-plugin\/package\.json version is/);
  assert.match(r.stderr, /CHANGELOG\.md has no/);
  assert.match(r.stderr, /README\.md says 37 tests \(badge line 3\)/);
});

test("--vitest-json is required", () => {
  const r = run(["--root", repoRoot]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--vitest-json is required\nusage: /);
});

test("the real repo's files are in the format the gate reads", () => {
  // The count comes from the README badge, so this pins format and the other
  // checks, not the count itself; CI checks the count against the real run.
  const badge = readFileSync(join(repoRoot, "README.md"), "utf8").match(/badge\/tests-(\d+)-/);
  assert.ok(badge, "README.md has no tests badge");
  const total = Number(badge[1]);
  const dir = mkdtempSync(join(tmpdir(), "release-consistency-"));
  fixtureDirs.push(dir);
  const reportPath = join(dir, "vitest.json");
  writeFileSync(reportPath, JSON.stringify({ ...GREEN_REPORT, numTotalTests: total, numPassedTests: total }));
  const r = run(["--vitest-json", reportPath, "--root", repoRoot]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, new RegExp(`^release consistency ok: .*README says ${total} tests`));
});
