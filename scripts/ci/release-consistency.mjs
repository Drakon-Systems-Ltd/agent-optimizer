// CI gate: release metadata must match reality. Fails (exit 1, every problem
// listed) unless all of these hold under --root:
//
//   1. package.json, openclaw-plugin/package.json and
//      openclaw-plugin/openclaw.plugin.json carry the same version.
//   2. CHANGELOG.md has a "## [<version>]" heading (optionally followed by
//      " - YYYY-MM-DD") for that version. "## [Unreleased]" does not count.
//   3. README.md's test count — the shields badge "tests-<N>-" AND every
//      "<N> tests" mention — equals numTotalTests in the Vitest JSON report of
//      the same run, and that report is green and non-empty.
//   4. The "Current to OpenClaw v<A> and Hermes Agent <B>" line in README.md
//      and skills/agent-optimizer/SKILL.md matches ADVISORY_TABLE_CURRENT and
//      HERMES_AGENT_CURRENT. CHANGELOG's historical lines are not checked.
//
// Test count = numTotalTests: every test Vitest collected, skipped and todo
// included. That is the total Vitest's own summary prints and what the README
// number has always meant; subtracting skips would make the README change
// whenever a test is temporarily skipped.
//
// The two constants are read from the BUILT output (dist/), so run
// `npm run build` first; CI does. Read-only, no dependencies, no network.
//
// Run: node scripts/ci/release-consistency.mjs --vitest-json <report.json> [--root <repo dir>]
//      (or `npm run release-check`, which builds, runs Vitest and then this)

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const USAGE = "usage: node scripts/ci/release-consistency.mjs --vitest-json <report.json> [--root <repo dir>]";
const VITEST_CMD = "npx vitest run --reporter=default --reporter=json --outputFile.json=<report.json>";

let args;
try {
  args = parseArgs({ options: { "vitest-json": { type: "string" }, root: { type: "string" } } }).values;
  if (!args["vitest-json"]) throw new Error("--vitest-json is required");
} catch (err) {
  console.error(`${err.message}\n${USAGE}`);
  process.exit(2);
}

const root = resolve(args.root ?? process.cwd());
const reportPath = resolve(args["vitest-json"]);

const failures = [];
const fail = (message) => failures.push(message);

/** File text, or null (and a recorded failure) when it cannot be read. */
function read(rel) {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch {
    fail(`${rel} is missing or unreadable under ${root}. Restore it.`);
    return null;
  }
}

/** Parsed JSON, or null (and a recorded failure) when missing or invalid. */
function readJson(rel) {
  const text = read(rel);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    fail(`${rel} is not valid JSON (${err.message}). Fix its syntax.`);
    return null;
  }
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// --- 1. One version across the root and plugin manifests -------------------

const pkg = readJson("package.json");
let version = null;
if (pkg) {
  if (typeof pkg.version === "string" && pkg.version) version = pkg.version;
  else fail(`package.json has no "version" string. Set it to the release version.`);
}
for (const rel of ["openclaw-plugin/package.json", "openclaw-plugin/openclaw.plugin.json"]) {
  const manifest = readJson(rel);
  if (manifest && version && manifest.version !== version) {
    fail(`${rel} version is ${JSON.stringify(manifest.version)}; package.json is "${version}". Set it to "${version}".`);
  }
}

// --- 2. CHANGELOG has a section for this version ----------------------------

const changelog = read("CHANGELOG.md");
if (changelog !== null && version) {
  const heading = new RegExp(`^## \\[${escapeRegExp(version)}\\](?: - \\d{4}-\\d{2}-\\d{2})?[ \\t]*\\r?$`, "m");
  if (!heading.test(changelog)) {
    fail(
      `CHANGELOG.md has no "## [${version}]" section heading for the package.json version ([Unreleased] does not count). ` +
        `Add a "## [${version}]" heading (optionally "## [${version}] - YYYY-MM-DD") above the previous release.`,
    );
  }
}

// --- 3. README test count == what Vitest actually ran -----------------------

let ran = null;
let report = null;
try {
  report = JSON.parse(readFileSync(reportPath, "utf8"));
} catch (err) {
  fail(`Vitest JSON report ${reportPath} could not be read (${err.message}). Produce it with: ${VITEST_CMD}`);
}
if (report) {
  const { numTotalTests, numFailedTests, numFailedTestSuites, success } = report;
  if (Number.isInteger(numTotalTests) && numTotalTests > 0) {
    ran = numTotalTests;
  } else {
    fail(
      `Vitest report ${reportPath} has numTotalTests ${JSON.stringify(numTotalTests)} — an empty or broken report, not a real run. ` +
        `Re-run the suite with: ${VITEST_CMD}`,
    );
  }
  if (numFailedTests !== 0 || success !== true) {
    fail(
      `Vitest report ${reportPath} is not green: ${JSON.stringify(numFailedTests)} failed tests, ` +
        `${JSON.stringify(numFailedTestSuites)} failed suites, success ${JSON.stringify(success)}. ` +
        `Fix the failing tests; the README count is only valid against a passing run.`,
    );
  }
}

const readme = read("README.md");
if (readme !== null) {
  const real = ran ?? "<N>";
  const places = [
    {
      name: "badge",
      pattern: /badge\/tests-(\d+)-/g,
      missing: `README.md has no shields test-count badge ("img.shields.io/badge/tests-<N>-..."). Restore it with tests-${real}-.`,
    },
    {
      name: "summary",
      pattern: /\b(\d[\d,]*) tests\b/g,
      missing: `README.md has no "<N> tests" in its summary line. Restore it as "${real} tests".`,
    },
  ];
  for (const { name, pattern, missing } of places) {
    const hits = [...readme.matchAll(pattern)];
    if (hits.length === 0) fail(missing);
    for (const hit of hits) {
      if (ran !== null && Number(hit[1].replaceAll(",", "")) !== ran) {
        fail(
          `README.md says ${hit[1]} tests (${name} line ${lineOf(readme, hit.index)}); vitest ran ${ran}. ` +
            `Update both the badge and the summary line.`,
        );
      }
    }
  }
}

// --- 4. "Current to OpenClaw v<A> and Hermes Agent <B>" ---------------------

/** A string constant exported by a built module, or null (and a recorded failure). */
async function builtConstant(name, distRel) {
  const file = join(root, distRel);
  if (!existsSync(file)) {
    fail(`${distRel} not found under ${root} — run "npm run build" first (${name} is read from the built output).`);
    return null;
  }
  let value;
  try {
    value = (await import(pathToFileURL(file).href))[name];
  } catch (err) {
    fail(`${distRel} could not be loaded (${err.message}) — run "npm run build" first.`);
    return null;
  }
  if (typeof value !== "string" || !value) {
    fail(`${distRel} does not export ${name} as a non-empty string — dist is stale or the export was removed. Run "npm run build", or restore the export.`);
    return null;
  }
  return value;
}

const openclaw = {
  label: "OpenClaw v",
  name: "ADVISORY_TABLE_CURRENT",
  src: "src/auditors/openclaw/security-advisories.ts",
  value: await builtConstant("ADVISORY_TABLE_CURRENT", "dist/auditors/openclaw/security-advisories.js"),
};
const hermes = {
  label: "Hermes Agent ",
  name: "HERMES_AGENT_CURRENT",
  src: "src/auditors/hermes/config-version.ts",
  value: await builtConstant("HERMES_AGENT_CURRENT", "dist/auditors/hermes/config-version.js"),
};

// A dotted numeric version with an optional pre-release tag; the sentence's own
// trailing full stop is not part of it.
const VERSION_TOKEN = String.raw`\d+(?:\.\d+)*(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?`;
const CURRENT_TO = new RegExp(`Current to OpenClaw v(${VERSION_TOKEN}) and Hermes Agent (${VERSION_TOKEN})`, "g");

for (const rel of ["README.md", "skills/agent-optimizer/SKILL.md"]) {
  const text = rel === "README.md" ? readme : read(rel);
  if (text === null) continue;
  const hits = [...text.matchAll(CURRENT_TO)];
  if (hits.length === 0) {
    fail(
      `${rel} has no "Current to OpenClaw v<A> and Hermes Agent <B>" line. ` +
        `Add: "Current to OpenClaw v${openclaw.value ?? "<A>"} and Hermes Agent ${hermes.value ?? "<B>"}."`,
    );
  }
  for (const hit of hits) {
    for (const [said, constant] of [[hit[1], openclaw], [hit[2], hermes]]) {
      if (constant.value !== null && said !== constant.value) {
        fail(
          `${rel} line ${lineOf(text, hit.index)} says "${constant.label}${said}"; ${constant.name} in ${constant.src} is "${constant.value}". ` +
            `Change the line to "${constant.label}${constant.value}" (or bump the constant if the docs are right).`,
        );
      }
    }
  }
}

// --- Result -----------------------------------------------------------------

if (failures.length > 0) {
  console.error(`release consistency: ${failures.length} problem${failures.length === 1 ? "" : "s"}`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(
  `release consistency ok: v${version} in all manifests and CHANGELOG; README says ${ran} tests (vitest ran ${ran}); ` +
    `current to OpenClaw v${openclaw.value} and Hermes Agent ${hermes.value}`,
);
