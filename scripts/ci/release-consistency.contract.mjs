// Contract for scripts/ci/release-consistency.mjs, the CI gate that keeps
// release metadata (manifest versions, CHANGELOG section, README test count,
// "Current to" versions) in step with reality.
//
// Each case runs the real script as a child process against a throwaway
// fixture root: fake manifests, CHANGELOG, README, SKILL.md, built constant
// modules and a Vitest JSON report. One fixture is consistent; every other
// case breaks exactly one thing and expects exit 1 with the message that says
// what to change — or hides, moves or decorates one thing, to pin that only
// visible Markdown (not comments, not code), the summary line and whole
// version tokens count, each with its passing counterpart. The last
// case runs the script against THIS repo with a synthetic report, pinning the
// real files' format (needs `npm run build` first, like the gate itself; CI
// builds before this runs).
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

**Multi-system: A + B (read-only).** Auditor modules, ${TESTS} tests, 25 optimize dimensions. Current to OpenClaw v${OPENCLAW} and Hermes Agent ${HERMES}.
`;
const BADGE_LINE = README.split("\n")[2];
const SUMMARY_LINE = README.split("\n")[4];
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
 * (null deletes a file); `report` overrides fields of the green Vitest report;
 * `reportJson` replaces the report file's whole text.
 */
function check({ files = {}, report = {}, reportJson } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "release-consistency-"));
  fixtureDirs.push(dir);
  for (const [rel, text] of Object.entries({ ...baseFiles(), ...files })) {
    if (text === null) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const reportPath = join(dir, "vitest.json");
  writeFileSync(reportPath, reportJson ?? JSON.stringify({ ...GREEN_REPORT, ...report }));
  return run(["--vitest-json", reportPath, "--root", dir]);
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const crlf = (text) => text.replaceAll("\n", "\r\n");
/** The consistent tree's text files as a Windows checkout has them. */
const crlfFiles = (files = {}) =>
  Object.fromEntries(Object.entries({ ...baseFiles(), ...files }).map(([rel, text]) => [rel, text && crlf(text)]));
/** A fenced example nested in a list item, as release instructions quote one. */
const listExample = (line) => `1. Example release note:\n\n    \`\`\`markdown\n    ${line}\n    \`\`\`\n`;
const NO_HEADING = /CHANGELOG\.md has no visible "## \[1\.2\.3\]" section heading .*HTML comments and code do not count/;
const NO_BADGE = /README\.md has no visible shields test-count badge .*HTML comments and code do not count\)\. Restore it with tests-42-\./;
const NO_CURRENT_TO = (rel) =>
  new RegExp(`${escapeRegExp(rel)} has no visible "Current to OpenClaw v<A> and Hermes Agent <B>" line \\(HTML comments and code do not count\\)\\.`);

function run(argv) {
  const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function assertPasses(r) {
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}\n${r.stdout}${r.stderr}`);
  assert.equal(r.stderr, "");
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

test("a CHANGELOG heading dated after an en dash or an em dash counts", () => {
  for (const dash of ["\u2013", "\u2014"]) {
    assertPasses(check({ files: { "CHANGELOG.md": `## [Unreleased]\n\n## [${VERSION}] ${dash} 2030-02-03\n` } }));
  }
});

test("a CHANGELOG heading with something other than a date after it does not count", () => {
  for (const tail of [" - soon", " 2030-02-03", " -- 2030-02-03", "-rc.1"]) {
    const r = check({ files: { "CHANGELOG.md": `## [Unreleased]\n\n## [${VERSION}]${tail}\n` } });
    assertSingleFailure(r, /CHANGELOG\.md has no visible "## \[1\.2\.3\]" section heading/);
  }
});

test("a CHANGELOG heading inside an HTML comment or a fenced code block does not count", () => {
  const hidden = {
    "one-line comment": `<!-- ## [${VERSION}] -->`,
    "multi-line comment": `<!--\n## [${VERSION}]\n\n- Draft.\n-->`,
    "backtick fence": `\`\`\`markdown\n## [${VERSION}]\n\`\`\``,
    "tilde fence": `~~~\n## [${VERSION}]\n~~~`,
    "longer fence holding a shorter one": `\`\`\`\`\n\`\`\`\n## [${VERSION}]\n\`\`\`\n\`\`\`\``,
    "comment that is never closed": `<!-- draft\n## [${VERSION}]`,
    "fence indented under a list item": `- Template:\n\n    \`\`\`\n## [${VERSION}]\n    \`\`\``,
    "fence indented with a tab": `\t~~~\n## [${VERSION}]\n\t~~~`,
  };
  for (const [what, block] of Object.entries(hidden)) {
    const r = check({ files: { "CHANGELOG.md": `# Changelog\n\n## [Unreleased]\n\n${block}\n\n## [1.2.2] - 2030-01-01\n` } });
    assert.equal(r.status, 1, `${what}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, NO_HEADING);
  }
});

test("a visible CHANGELOG heading after a closed comment or code block counts", () => {
  const before = {
    "comment": "<!-- release notes below -->",
    "comment marker inside a code block": "```html\n<!-- not a comment: this is code\n```",
    "fence marker inside a comment": "<!--\n```\n-->",
    "inline code that looks like a fence": "```not a fence``` and more text",
    "closed fence indented under a list item": "- Template:\n\n    ```\n    ## [0.0.0]\n    ```",
    "comment marker inside inline code": "Wrap drafts in `<!--` and `-->` markers.",
    "comment marker inside double-backtick code": "The opener is ``<!--`` (never closed here).",
    "one stray backtick before a real comment": "A ` on its own. <!-- note -->",
  };
  for (const [what, block] of Object.entries(before)) {
    const r = check({ files: { "CHANGELOG.md": `# Changelog\n\n${block}\n\n## [${VERSION}]\n` } });
    assert.equal(r.status, 0, `${what}: expected exit 0\n${r.stdout}${r.stderr}`);
  }
});

test("a real comment opener still hides what follows, whatever inline code is near it", () => {
  for (const opener of ["<!-- draft", "`code` <!-- draft", "<!-- `draft"]) {
    const r = check({ files: { "CHANGELOG.md": `# Changelog\n\n${opener}\n\n## [${VERSION}]\n` } });
    assert.equal(r.status, 1, `${opener}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, NO_HEADING);
  }
});

test("a consistent release with CRLF line endings passes", () => {
  assertPasses(check({ files: crlfFiles() }));
  // Code blocks are still code: a stale badge and a stale statement inside them are not claims.
  const old = BADGE_LINE.replace(`tests-${TESTS}-`, "tests-37-");
  assertPasses(
    check({
      files: crlfFiles({
        "README.md": `${README}\n\`\`\`md\n${old}\n\`\`\`\n`,
        "skills/agent-optimizer/SKILL.md": `${SKILL}\n${listExample("Current to OpenClaw v2029.1.1 and Hermes Agent 0.98.0.")}`,
      }),
    }),
  );
});

test("CRLF line endings do not make a fenced or commented-out CHANGELOG heading visible", () => {
  for (const block of [`\`\`\`markdown\n## [${VERSION}]\n\`\`\``, `~~~\n## [${VERSION}]\n~~~`, `<!--\n## [${VERSION}]\n-->`]) {
    const r = check({ files: crlfFiles({ "CHANGELOG.md": `# Changelog\n\n## [Unreleased]\n\n${block}\n\n## [1.2.2] - 2030-01-01\n` }) });
    assert.equal(r.status, 1, `${JSON.stringify(block)}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, NO_HEADING);
  }
});

test("CHANGELOG without a section for this version fails", () => {
  // Neighbouring versions, a longer version with the same prefix and a deeper
  // heading level are not this version's section.
  const r = check({ files: { "CHANGELOG.md": `## [Unreleased]\n\n## [1.2.30]\n\n### [${VERSION}]\n\n## [1.2.2]\n` } });
  assertSingleFailure(r, /CHANGELOG\.md has no visible "## \[1\.2\.3\]" section heading .* Add a "## \[1\.2\.3\]" heading/);
});

test("CHANGELOG with only [Unreleased] fails", () => {
  const r = check({ files: { "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n- Something.\n" } });
  assertSingleFailure(r, /CHANGELOG\.md has no visible "## \[1\.2\.3\]" section heading .*\(\[Unreleased\], HTML comments and code do not count\)/);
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
  assertSingleFailure(r, /README\.md has no visible shields test-count badge .* Restore it with tests-42-\./);
});

test("a badge hidden in an HTML comment or a code block is a missing badge", () => {
  const hidden = {
    "comment": `<!-- ${BADGE_LINE} -->`,
    "multi-line comment": `<!--\n${BADGE_LINE}\n-->`,
    "backtick fence": `\`\`\`\n${BADGE_LINE}\n\`\`\``,
    "tilde fence": `~~~md\n${BADGE_LINE}\n~~~`,
    "inline code": `\`${BADGE_LINE}\``,
    "double-backtick inline code": `Badge source: \`\` ${BADGE_LINE} \`\`.`,
    "fence indented under a list item": listExample(BADGE_LINE),
  };
  for (const [what, block] of Object.entries(hidden)) {
    const r = check({ files: { "README.md": README.replace(BADGE_LINE, block) } });
    assert.equal(r.status, 1, `${what}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, NO_BADGE);
  }
});

test("a badge URL that is not a Markdown image link is a missing badge", () => {
  for (const notABadge of [
    `Badge: https://img.shields.io/badge/tests-${TESTS}-brightgreen`,
    `[tests](https://img.shields.io/badge/tests-${TESTS}-brightgreen)`,
    `[![tests](https://example.invalid/badge/tests-${TESTS}-brightgreen)](https://example.invalid)`,
  ]) {
    const r = check({ files: { "README.md": README.replace(BADGE_LINE, notABadge) } });
    assertSingleFailure(r, /README\.md has no visible shields test-count badge/);
  }
});

test("a second visible badge with a stale count fails even when the first is right", () => {
  const stale = `<img src="https://img.shields.io/badge/tests-37-red">`;
  const r = check({ files: { "README.md": README.replace(BADGE_LINE, `${BADGE_LINE}\n${stale}`) } });
  assertSingleFailure(r, /README\.md says 37 tests \(badge line 4\); vitest ran 42\./);
});

test("a stale badge inside a comment or code is not a claim", () => {
  const old = BADGE_LINE.replace(`tests-${TESTS}-`, "tests-37-");
  assertPasses(check({ files: { "README.md": `${README}\n<!-- ${old} -->\n\n\`\`\`md\n${old}\n\`\`\`\n` } }));
  assertPasses(check({ files: { "README.md": `${README}\nIt used to read \`${old}\`.\n\n${listExample(old)}` } }));
});

test("a comment opener shown as inline code above the summary hides nothing", () => {
  const quoted = README.replace(BADGE_LINE, `${BADGE_LINE}\n\nRelease notes may be drafted inside \`<!--\` markers.`);
  assertPasses(check({ files: { "README.md": quoted } }));
  // The same opener outside code is a comment that never closes: nothing after it is visible.
  const r = check({ files: { "README.md": quoted.replace("`<!--`", "<!--") } });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /README\.md has no visible summary line/);
  assert.match(r.stderr, NO_CURRENT_TO("README.md"));
});

test("a missing summary count fails instead of passing silently", () => {
  const r = check({ files: { "README.md": README.replace(`${TESTS} tests, `, "") } });
  assertSingleFailure(r, /README\.md has no "<N> tests" in its summary line \(line 5\)\. Restore it as "42 tests"\./);
});

test("the right count in another paragraph does not stand in for the summary line", () => {
  const moved = `${README.replace(`${TESTS} tests, `, "")}\nThe suite has ${TESTS} tests.\n`;
  const r = check({ files: { "README.md": moved } });
  assertSingleFailure(r, /README\.md has no "<N> tests" in its summary line \(line 5\)\. Restore it as "42 tests"\./);
});

test('"<N> tests" in other prose is not a count claim', () => {
  const prose = `${README}\n## Hermes\n\nThe drift check is covered by 12 tests; see the 3 tests in \`tests/x.test.ts\`.\n`;
  assertPasses(check({ files: { "README.md": prose } }));
});

test("a summary line hidden in an HTML comment is a missing summary line", () => {
  const r = check({ files: { "README.md": README.replace(SUMMARY_LINE, `<!-- ${SUMMARY_LINE} -->`) } });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^release consistency: 2 problems$/m);
  assert.match(r.stderr, /README\.md has no visible summary line \(the line starting "\*\*Multi-system:", or containing "Current to OpenClaw"\) to carry the test count\. Restore it, with "42 tests" in it\./);
  assert.match(r.stderr, /README\.md has no visible "Current to OpenClaw v<A> and Hermes Agent <B>" line/);
});

test("the summary line is found by its Current-to statement when the lead-in is reworded", () => {
  const reworded = README.replace("**Multi-system: A + B (read-only).**", "**Everything in one place.**");
  assertPasses(check({ files: { "README.md": reworded } }));
  const stale = check({ files: { "README.md": reworded.replace(`${TESTS} tests`, "37 tests") } });
  assertSingleFailure(stale, /README\.md says 37 tests \(summary line 5\); vitest ran 42\./);
});

test("two counts on the summary line fail, even when one is right", () => {
  const r = check({ files: { "README.md": README.replace(`${TESTS} tests, `, `${TESTS} tests, 37 tests, `) } });
  assertSingleFailure(r, /README\.md states the test count 2 times in its summary line \(line 5: "42 tests", "37 tests"\)\. Keep exactly one, "42 tests"\./);
});

test("failed tests in the Vitest report fail the gate", () => {
  const r = check({ report: { numPassedTests: TESTS - 2, numFailedTests: 2, numFailedTestSuites: 1, success: false } });
  assertSingleFailure(r, /is not green: 2 failed tests, 1 failed suites, success false\. Fix the failing tests/);
});

test("failed suites fail the gate even when the report claims success", () => {
  const r = check({ report: { numFailedTestSuites: 1, numFailedTests: 0, success: true } });
  assertSingleFailure(r, /is not green: 0 failed tests, 1 failed suites, success true\. Fix the failing tests/);
});

test("a report missing a failure counter or the success flag fails the gate", () => {
  for (const field of ["numFailedTests", "numFailedTestSuites", "success"]) {
    const { [field]: _dropped, ...partial } = GREEN_REPORT;
    const r = check({ reportJson: JSON.stringify(partial) });
    assert.equal(r.status, 1, `without ${field}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, /is not green: /);
  }
});

test("a report that is not a JSON object fails the gate", () => {
  for (const [json, shown] of [["null", "null"], ["[]", "\\[\\]"], ["42", "42"], ['"ok"', '"ok"'], ["true", "true"]]) {
    const r = check({ reportJson: json });
    assert.equal(r.status, 1, `${json}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, new RegExp(`Vitest report .*vitest\\.json is ${shown}, not a JSON object — not a Vitest run\\. Re-run the suite with: npx vitest run`));
    assert.doesNotMatch(r.stdout, /release consistency ok/);
  }
});

test("the README count is not compared against a report that is not a green run", () => {
  // The README is wrong too, but only the report is reported: its count is not
  // trusted enough to say what the README should be.
  const r = check({
    files: { "README.md": README.replaceAll(String(TESTS), "37") },
    report: { numFailedTestSuites: 1 },
  });
  assertSingleFailure(r, /is not green: 0 failed tests, 1 failed suites, success true\./);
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

test("a version suffix in the docs is compared, not dropped", () => {
  for (const suffix of ["+build.1", "rc1", "-rc.1", ".1", "_1", "~beta", "--rc.1", "-.1", ".-rc1", "-", "--", "+"]) {
    const readme = check({ files: { "README.md": README.replace(`Hermes Agent ${HERMES}.`, `Hermes Agent ${HERMES}${suffix}.`) } });
    assert.equal(readme.status, 1, `README ${suffix}: expected exit 1\n${readme.stdout}${readme.stderr}`);
    assertSingleFailure(readme, new RegExp(`README\\.md line 5 says "Hermes Agent ${escapeRegExp(HERMES + suffix)}"; HERMES_AGENT_CURRENT in .* is "0\\.99\\.1"\\.`));

    const skill = check({ files: { "skills/agent-optimizer/SKILL.md": SKILL.replace(`OpenClaw v${OPENCLAW}`, `OpenClaw v${OPENCLAW}${suffix}`) } });
    assert.equal(skill.status, 1, `SKILL.md ${suffix}: expected exit 1\n${skill.stdout}${skill.stderr}`);
    assertSingleFailure(skill, new RegExp(`SKILL\\.md line 3 says "OpenClaw v${escapeRegExp(OPENCLAW + suffix)}"; ADVISORY_TABLE_CURRENT in .* is "2030\\.1\\.2"\\.`));
  }
});

test("a constant with a multi-part pre-release or build tag matches docs that say the same", () => {
  for (const tagged of ["0.99.1-rc-hotfix", "0.99.1-rc.1+build.7", "0.99.1rc1", "0.99.1-rc--1"]) {
    const r = check({
      files: {
        [HERMES_DIST]: `export const HERMES_AGENT_CURRENT = ${JSON.stringify(tagged)};\n`,
        "README.md": README.replace(`Hermes Agent ${HERMES}.`, `Hermes Agent ${tagged}.`),
        "skills/agent-optimizer/SKILL.md": SKILL.replace(`Hermes Agent ${HERMES} `, `Hermes Agent ${tagged} `),
      },
    });
    assert.equal(r.status, 0, `${tagged}: expected exit 0\n${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.includes(`Hermes Agent ${tagged}\n`), r.stdout);
  }
});

test("a trailing hyphen in one document is not dropped from a tagged version", () => {
  const tagged = "0.99.1-rc--1";
  const r = check({
    files: {
      [HERMES_DIST]: `export const HERMES_AGENT_CURRENT = ${JSON.stringify(tagged)};\n`,
      "README.md": README.replace(`Hermes Agent ${HERMES}.`, `Hermes Agent ${tagged}-.`),
      "skills/agent-optimizer/SKILL.md": SKILL.replace(`Hermes Agent ${HERMES} `, `Hermes Agent ${tagged} `),
    },
  });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assertSingleFailure(r, /README\.md line 5 says "Hermes Agent 0\.99\.1-rc--1-"; HERMES_AGENT_CURRENT in .* is "0\.99\.1-rc--1"\./);
});

test("a version is read to the end of its run, not to the last letter or digit", () => {
  // A constant ending in "-" matches docs that say the same; one document that
  // glues more version characters on (".-") is named whole, never truncated.
  for (const tagged of ["0.99.1-rc--1-", "0.99.1-rc.1-"]) {
    const files = {
      [HERMES_DIST]: `export const HERMES_AGENT_CURRENT = ${JSON.stringify(tagged)};\n`,
      "README.md": README.replace(`Hermes Agent ${HERMES}.`, `Hermes Agent ${tagged}.`),
      "skills/agent-optimizer/SKILL.md": SKILL.replace(`Hermes Agent ${HERMES} `, `Hermes Agent ${tagged} `),
    };
    const ok = check({ files });
    assert.equal(ok.status, 0, `${tagged}: expected exit 0\n${ok.stdout}${ok.stderr}`);
    const bad = check({ files: { ...files, "README.md": README.replace(`Hermes Agent ${HERMES}.`, `Hermes Agent ${tagged}.-.`) } });
    assert.equal(bad.status, 1, `${tagged}.-: expected exit 1\n${bad.stdout}${bad.stderr}`);
    assertSingleFailure(bad, new RegExp(`README\\.md line 5 says "Hermes Agent ${escapeRegExp(tagged + ".-")}"; HERMES_AGENT_CURRENT in .* is "${escapeRegExp(tagged)}"\\.`));
  }
  for (const said of [`${HERMES}.-`, `${HERMES}._1`, `${HERMES}~.x`]) {
    const r = check({ files: { "README.md": README.replace(`Hermes Agent ${HERMES}.`, `Hermes Agent ${said}.`) } });
    assert.equal(r.status, 1, `${said}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, new RegExp(`README\\.md line 5 says "Hermes Agent ${escapeRegExp(said)}"; HERMES_AGENT_CURRENT in .* is "0\\.99\\.1"\\.`));
  }
});

test("a tagged constant does not match docs that give only its prefix", () => {
  const r = check({ files: { [HERMES_DIST]: `export const HERMES_AGENT_CURRENT = "0.99.1-rc-hotfix";\n` } });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^release consistency: 2 problems$/m);
  assert.match(r.stderr, /README\.md line 5 says "Hermes Agent 0\.99\.1"; HERMES_AGENT_CURRENT in .* is "0\.99\.1-rc-hotfix"\./);
  assert.match(r.stderr, /SKILL\.md line 3 says "Hermes Agent 0\.99\.1"; HERMES_AGENT_CURRENT in .* is "0\.99\.1-rc-hotfix"\./);
});

test("the sentence's own punctuation and markup after a version are not part of it", () => {
  for (const after of [".", ",", ";", ":", ")", ").", "),", ".**", "**.", ".__", ".*", '."', ".</b>", "!", "?", "]", "\u2014see below", " (named profiles too).", "\n", ""]) {
    const skill = `# Skill\n\nCurrent to OpenClaw v${OPENCLAW} and Hermes Agent ${HERMES}${after}`;
    const r = check({ files: { "skills/agent-optimizer/SKILL.md": skill } });
    assert.equal(r.status, 0, `${JSON.stringify(after)}: expected exit 0\n${r.stdout}${r.stderr}`);
  }
  // The README sentence in parentheses, and in bold.
  const sentence = `Current to OpenClaw v${OPENCLAW} and Hermes Agent ${HERMES}`;
  for (const wrapped of [`(${sentence}).`, `**${sentence}.**`, `_(${sentence})_`]) {
    const r = check({ files: { "README.md": README.replace(`${sentence}.`, wrapped) } });
    assert.equal(r.status, 0, `${wrapped}: expected exit 0\n${r.stdout}${r.stderr}`);
  }
});

test("punctuation after a version does not hide a suffix or a wrong version", () => {
  for (const [said, after] of [[`${HERMES}+build.1`, ")."], [`${HERMES}rc1`, ".**"], [`${HERMES}-rc.1`, "),"], [`${HERMES}--rc.1`, ")."], ["0.99.2", ")."], ["0.99", ".**"]]) {
    const r = check({ files: { "README.md": README.replace(`Hermes Agent ${HERMES}.`, `Hermes Agent ${said}${after}`) } });
    assert.equal(r.status, 1, `${said}${after}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(r, new RegExp(`README\\.md line 5 says "Hermes Agent ${escapeRegExp(said)}"; HERMES_AGENT_CURRENT in .* is "0\\.99\\.1"\\.`));
  }
});

test("a tagged OpenClaw constant matches docs that say the same, and not its prefix", () => {
  const tagged = `${OPENCLAW}-beta.1`;
  const dist = { [OPENCLAW_DIST]: `export const ADVISORY_TABLE_CURRENT = ${JSON.stringify(tagged)};\n` };
  const said = (text) => text.replace(`OpenClaw v${OPENCLAW} `, `OpenClaw v${tagged} `);
  assertPasses(check({ files: { ...dist, "README.md": said(README), "skills/agent-optimizer/SKILL.md": said(SKILL) } }));
  const r = check({ files: { ...dist, "README.md": said(README) } });
  assertSingleFailure(r, /SKILL\.md line 3 says "OpenClaw v2030\.1\.2"; ADVISORY_TABLE_CURRENT in .* is "2030\.1\.2-beta\.1"\./);
});

test("a Current-to line hidden in an HTML comment or a code block is a missing line", () => {
  const line = SKILL.split("\n")[2];
  const hidden = [
    `<!-- ${line} -->`,
    `<!--\n${line}\n-->`,
    `\`\`\`\n${line}\n\`\`\``,
    `~~~text\n${line}\n~~~`,
    listExample(line),
    `Write it as \`${line}\`.`,
  ];
  for (const block of hidden) {
    const r = check({ files: { "skills/agent-optimizer/SKILL.md": SKILL.replace(line, block) } });
    assert.equal(r.status, 1, `${JSON.stringify(block)}: expected exit 1\n${r.stdout}${r.stderr}`);
    assertSingleFailure(
      r,
      /skills\/agent-optimizer\/SKILL\.md has no visible "Current to OpenClaw v<A> and Hermes Agent <B>" line \(HTML comments and code do not count\)\. Add: "Current to OpenClaw v2030\.1\.2 and Hermes Agent 0\.99\.1\."/,
    );
  }
});

test("a stale Current-to line inside a comment or code is not a claim", () => {
  const old = "Current to OpenClaw v2029.1.1 and Hermes Agent 0.98.0.";
  assertPasses(check({ files: { "skills/agent-optimizer/SKILL.md": `${SKILL}\n<!-- was: ${old} -->\n\n\`\`\`\n${old}\n\`\`\`\n` } }));
  assertPasses(check({ files: { "skills/agent-optimizer/SKILL.md": `${SKILL}\n${listExample(old)}\nIt used to read \`${old}\`.\n` } }));
});

test("a missing Current-to line fails, in either file", () => {
  const skill = check({ files: { "skills/agent-optimizer/SKILL.md": "# Skill\n\nNo coverage statement.\n" } });
  assertSingleFailure(
    skill,
    /skills\/agent-optimizer\/SKILL\.md has no visible "Current to OpenClaw v<A> and Hermes Agent <B>" line .* Add: "Current to OpenClaw v2030\.1\.2 and Hermes Agent 0\.99\.1\."/,
  );
  const readme = check({ files: { "README.md": README.replace(/ Current to .*\./, "") } });
  assertSingleFailure(readme, /README\.md has no visible "Current to OpenClaw v<A> and Hermes Agent <B>" line/);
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
