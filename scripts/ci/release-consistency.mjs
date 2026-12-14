// CI gate: release metadata must match reality. Fails (exit 1, every problem
// listed) unless all of these hold under --root:
//
//   1. package.json, openclaw-plugin/package.json and
//      openclaw-plugin/openclaw.plugin.json carry the same version.
//   2. CHANGELOG.md has a "## [<version>]" heading (optionally followed by
//      " - YYYY-MM-DD"; an en or em dash works too) for that version.
//      "## [Unreleased]" does not count.
//   3. README.md states the test count in two places, checked separately: the
//      shields badge "[![tests](https://img.shields.io/badge/tests-<N>-...)](...)"
//      and exactly one "<N> tests" on the summary line (the line starting
//      "**Multi-system:", else the first one containing "Current to OpenClaw").
//      Both equal numTotalTests in the Vitest JSON report of the same run, and
//      that report is a green, non-empty run. "<N> tests" in other prose is not
//      a count claim and is not checked.
//   4. The "Current to OpenClaw v<A> and Hermes Agent <B>" line in README.md
//      and skills/agent-optimizer/SKILL.md matches ADVISORY_TABLE_CURRENT and
//      HERMES_AGENT_CURRENT, compared as whole version tokens. CHANGELOG's
//      historical lines are not checked.
//
// Only VISIBLE Markdown counts in 2-4: HTML comments, fenced code blocks
// (indented ones too, as under a list item) and inline code spans are dropped
// before anything is matched, so a commented-out or quoted-as-code heading,
// badge or statement is a missing one, and a stale one is not a claim.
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

/** File text with LF line endings, or null (and a recorded failure) when it cannot be read. */
function read(rel) {
  try {
    return readFileSync(join(root, rel), "utf8").replace(/\r\n?/g, "\n");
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

/**
 * The Markdown a reader sees as prose: `text` (LF line endings) with fenced
 * code blocks (``` or ~~~, at any indentation), HTML comments and inline code
 * spans blanked out. Every input line yields one output line, so line numbers
 * still refer to the file. A fence or comment that is never closed hides the
 * rest of the file, as it does when rendered.
 */
function visibleMarkdown(text) {
  const out = [];
  let fence = null; // the opening run of ` or ~ while inside a fenced code block
  let inComment = false;
  for (const line of text.split("\n")) {
    const run = inComment ? null : line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      // Closed by a run of the same character, at least as long, alone on its line.
      if (run && run[1].startsWith(fence) && !run[2].trim()) fence = null;
      out.push("");
      continue;
    }
    // A backtick fence's info string cannot contain a backtick (that is inline code).
    if (run && !(run[1][0] === "`" && run[2].includes("`"))) {
      fence = run[1];
      out.push("");
      continue;
    }
    // Left to right, whichever starts first wins: a comment (which may run on
    // past this line), or a code span (a backtick run up to the next run of the
    // same length on this line). Each leaves a space, so the text either side
    // cannot fuse into a match.
    let kept = "";
    let rest = line;
    while (rest) {
      if (inComment) {
        const end = rest.indexOf("-->");
        if (end === -1) break;
        rest = rest.slice(end + 3);
        inComment = false;
        continue;
      }
      const next = rest.match(/<!--|(`+)/);
      if (!next) {
        kept += rest;
        break;
      }
      kept += rest.slice(0, next.index);
      rest = rest.slice(next.index + next[0].length);
      if (!next[1]) {
        inComment = true;
        kept += " ";
        continue;
      }
      const close = rest.match(new RegExp(`(?<!\`)${next[1]}(?!\`)`));
      if (close) rest = rest.slice(close.index + next[1].length);
      kept += close ? " " : next[1]; // backticks nothing closes are literal text
    }
    out.push(kept);
  }
  return out.join("\n");
}

/** Visible Markdown of a file, or null (and a recorded failure) when it cannot be read. */
function readVisible(rel) {
  const text = read(rel);
  return text === null ? null : visibleMarkdown(text);
}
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

const changelog = readVisible("CHANGELOG.md");
if (changelog !== null && version) {
  // The date may follow a hyphen, an en dash or an em dash.
  const heading = new RegExp(`^## \\[${escapeRegExp(version)}\\](?: [-\u2013\u2014] \\d{4}-\\d{2}-\\d{2})?[ \\t]*$`, "m");
  if (!heading.test(changelog)) {
    fail(
      `CHANGELOG.md has no visible "## [${version}]" section heading for the package.json version ` +
        `([Unreleased], HTML comments and code do not count). ` +
        `Add a "## [${version}]" heading (optionally "## [${version}] - YYYY-MM-DD") above the previous release.`,
    );
  }
}

// --- 3. README test count == what Vitest actually ran -----------------------

// The count is only compared against a report that is a real, green run: a
// JSON object with a positive integer numTotalTests, no failed tests, no
// failed suites and success true. Anything else fails here and leaves `ran`
// null, so the README is checked for format only.
let ran = null;
let report;
let parsed = false;
try {
  report = JSON.parse(readFileSync(reportPath, "utf8"));
  parsed = true;
} catch (err) {
  fail(`Vitest JSON report ${reportPath} could not be read (${err.message}). Produce it with: ${VITEST_CMD}`);
}
if (parsed) {
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    fail(
      `Vitest report ${reportPath} is ${JSON.stringify(report).slice(0, 40)}, not a JSON object — not a Vitest run. ` +
        `Re-run the suite with: ${VITEST_CMD}`,
    );
  } else {
    const { numTotalTests, numFailedTests, numFailedTestSuites, success } = report;
    const counted = Number.isInteger(numTotalTests) && numTotalTests > 0;
    const green = numFailedTests === 0 && numFailedTestSuites === 0 && success === true;
    if (!counted) {
      fail(
        `Vitest report ${reportPath} has numTotalTests ${JSON.stringify(numTotalTests)} — an empty or broken report, not a real run. ` +
          `Re-run the suite with: ${VITEST_CMD}`,
      );
    }
    if (!green) {
      fail(
        `Vitest report ${reportPath} is not green: ${JSON.stringify(numFailedTests)} failed tests, ` +
          `${JSON.stringify(numFailedTestSuites)} failed suites, success ${JSON.stringify(success)}. ` +
          `Fix the failing tests; the README count is only valid against a passing run.`,
      );
    }
    if (counted && green) ran = numTotalTests;
  }
}

const readme = readVisible("README.md");
if (readme !== null) {
  const real = ran ?? "<N>";
  const stale = (said, where) =>
    fail(`README.md says ${said} tests (${where}); vitest ran ${ran}. Update both the badge and the summary line.`);

  // Badge: a visible Markdown image link to the shields badge. Every visible
  // shields test-count URL must carry the real count, whatever markup it is in.
  // Only img.shields.io is scanned: a count on another badge host or a mirror
  // is not read, which is accepted — the required badge above is the claim.
  const BADGE = /\[!\[[^\]\n]*\]\(https:\/\/img\.shields\.io\/badge\/tests-\d+-[^)\s]*\)\]\([^)\s]*\)/;
  if (!BADGE.test(readme)) {
    fail(
      `README.md has no visible shields test-count badge ("[![tests](https://img.shields.io/badge/tests-<N>-...)](...)"; ` +
        `HTML comments and code do not count). Restore it with tests-${real}-.`,
    );
  }
  for (const hit of readme.matchAll(/img\.shields\.io\/badge\/tests-(\d+)-/g)) {
    if (ran !== null && Number(hit[1]) !== ran) stale(hit[1], `badge line ${lineOf(readme, hit.index)}`);
  }

  // Summary: the one line that states the project's numbers. Only that line is
  // read, so "<N> tests" elsewhere in the README is neither required nor wrong.
  const lines = readme.split("\n");
  let at = lines.findIndex((line) => line.startsWith("**Multi-system:"));
  if (at === -1) at = lines.findIndex((line) => line.includes("Current to OpenClaw"));
  if (at === -1) {
    fail(
      `README.md has no visible summary line (the line starting "**Multi-system:", or containing "Current to OpenClaw") ` +
        `to carry the test count. Restore it, with "${real} tests" in it.`,
    );
  } else {
    const counts = [...lines[at].matchAll(/\b(\d[\d,]*) tests\b/g)];
    if (counts.length === 0) {
      fail(`README.md has no "<N> tests" in its summary line (line ${at + 1}). Restore it as "${real} tests".`);
    } else if (counts.length > 1) {
      fail(
        `README.md states the test count ${counts.length} times in its summary line (line ${at + 1}: ` +
          `${counts.map((c) => `"${c[0]}"`).join(", ")}). Keep exactly one, "${real} tests".`,
      );
    } else if (ran !== null && Number(counts[0][1].replaceAll(",", "")) !== ran) {
      stale(counts[0][1], `summary line ${at + 1}`);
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

// A version is the WHOLE run of version characters (letters, digits, ".", "-",
// "+", "_", "~") after the label, minus only trailing ".", "_" and "~", which
// are sentence punctuation or Markdown ("0.23.6.", "0.23.6.**", "0.23.6.__").
// Nothing inside the run is ever dropped, so a suffix ("0.23.6+build.1",
// "0.23.6rc1", "0.23.6-.", "0.23.6-rc.1-.-") is always part of the version and
// is compared whole: those are not "0.23.6", and "0.23.6-rc-hotfix" is itself.
// Text glued on with characters outside that set ("0.23.6/x") is out of scope.
const VERSION = "([0-9A-Za-z.+_~-]*[0-9A-Za-z+-])(?=[._~]*(?![0-9A-Za-z.+_~-]))";

const CURRENT_TO = new RegExp(`Current to OpenClaw v${VERSION} and Hermes Agent ${VERSION}`, "g");

for (const rel of ["README.md", "skills/agent-optimizer/SKILL.md"]) {
  const text = rel === "README.md" ? readme : readVisible(rel);
  if (text === null) continue;
  const hits = [...text.matchAll(CURRENT_TO)];
  if (hits.length === 0) {
    fail(
      `${rel} has no visible "Current to OpenClaw v<A> and Hermes Agent <B>" line (HTML comments and code do not count). ` +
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
