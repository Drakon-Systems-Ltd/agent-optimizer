// Offline regression tests for the publish workflows' logic (node:test, zero
// dependencies). They run the SAME helper files the workflows run
// (clawhub-publish.mjs, npm-publish.mjs) as child processes, in a throwaway
// fixture directory, with PATH pointing at a directory that holds only stub
// `clawhub`, `npm` and `git` executables. Nothing here can reach a registry: the real
// CLIs are not on that PATH, and the stub exits 97 on any call a test did not
// script.
//
// Named *.contract.mjs, like scripts/docs-contract/, so Vitest's default glob
// (**/*.test.*) does not collect this node:test file.
//
// Run: node --test scripts/ci/publish-workflows.contract.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..", "..");
const CLAWHUB_HELPER = join(here, "clawhub-publish.mjs");
const NPM_HELPER = join(here, "npm-publish.mjs");

const VERSION = "0.17.1";
const SLUG = "drakon-agent-optimizer";
const PLUGIN = "@jarvis-drakon/agent-optimizer-openclaw-plugin";
const NPM_NAME = "@drakon-systems/agent-optimizer";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

// One stub serves as `clawhub`, `npm` and `git` (only "git rev-parse HEAD" is ever scripted). It answers from a scenario file:
// { "<exe> <key>": [ { exit, stdout, stderr, sleepMs }, ... ] }. The n-th call
// for a key gets the n-th answer (the last one repeats). Every call is appended
// to a log before the answer, so a call the helper gives up on is still counted.
// sleepMs delays the answer: a slow registry.
const STUB = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const exe = path.basename(process.argv[1]);
const args = process.argv.slice(2).filter((a) => a !== "--no-input");
const key = exe === "npm" ? (args[0] === "view" ? "view " + args[2] : args[0]) : args[0] + " " + args[1];
const id = exe + " " + key;
const log = process.env.STUB_CALLS;
const seen = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.id === id).length : 0;
fs.appendFileSync(log, JSON.stringify({ id, args }) + "\\n");
const answers = JSON.parse(fs.readFileSync(process.env.STUB_SCENARIO, "utf8"))[id];
if (!answers) { process.stderr.write("stub: unscripted call: " + id + "\\n"); process.exit(97); }
const a = answers[Math.min(seen, answers.length - 1)];
setTimeout(() => {
  if (a.stdout) process.stdout.write(a.stdout);
  if (a.stderr) process.stderr.write(a.stderr);
  process.exit(a.exit ?? 0);
}, a.sleepMs ?? 0);
`;

const fixtureDirs = [];
after(() => {
  for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true });
});

const skillMdWith = (frontMatter) => `---\n${frontMatter}\n---\n\n# Skill\n`;

function fixture({ skillVersion = VERSION, pluginVersion = VERSION, manifestVersion = VERSION, rootVersion = VERSION, skillMd } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "publish-wf-"));
  fixtureDirs.push(dir);
  const bin = join(dir, "bin");
  const work = join(dir, "work");
  mkdirSync(bin);
  mkdirSync(join(work, "skills", "agent-optimizer"), { recursive: true });
  mkdirSync(join(work, "openclaw-plugin"));
  // The stubs have no extension, so Node takes their module type from the
  // nearest package.json. Pin it here; a "type": "module" above TMPDIR must not.
  writeFileSync(join(bin, "package.json"), JSON.stringify({ type: "commonjs" }));
  for (const exe of ["clawhub", "npm", "git"]) {
    writeFileSync(join(bin, exe), STUB);
    chmodSync(join(bin, exe), 0o755);
  }
  writeFileSync(
    join(work, "skills", "agent-optimizer", "SKILL.md"),
    skillMd ?? skillMdWith(`name: agent-optimizer\nlicense: SEE LICENSE IN LICENSE.md\nmetadata:\n  author: Drakon Systems\n  version: ${skillVersion}\n  category: devtools`),
  );
  writeFileSync(join(work, "openclaw-plugin", "package.json"), JSON.stringify({ name: PLUGIN, version: pluginVersion }));
  writeFileSync(join(work, "openclaw-plugin", "openclaw.plugin.json"), JSON.stringify({ id: "agent-optimizer", version: manifestVersion }));
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: NPM_NAME, version: rootVersion }));
  writeFileSync(join(work, "pkg.tgz"), "not a real tarball, only bytes to hash\n");
  return { dir, bin, work, calls: join(dir, "calls.jsonl"), scenario: join(dir, "scenario.json"), output: join(dir, "github-output") };
}

/** Run a helper in the fixture. PATH is the stub directory and nothing else. */
function runHelper(fx, helper, argv, scenario, env = {}) {
  writeFileSync(fx.scenario, JSON.stringify(scenario));
  const startedAt = Date.now();
  const r = spawnSync(process.execPath, [helper, ...argv], {
    cwd: fx.work,
    encoding: "utf8",
    env: {
      PATH: fx.bin,
      STUB_SCENARIO: fx.scenario,
      STUB_CALLS: fx.calls,
      GITHUB_OUTPUT: fx.output,
      ...env,
    },
  });
  const calls = existsSync(fx.calls) ? readFileSync(fx.calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const output = existsSync(fx.output) ? readFileSync(fx.output, "utf8") : "";
  return { status: r.status, text: `${r.stdout}\n${r.stderr}`, calls, output, ids: calls.map((c) => c.id), ms: Date.now() - startedAt };
}

const CLAWHUB_ENV = {
  VERSION,
  SKILL_PATH: "skills/agent-optimizer",
  SKILL_SLUG: SLUG,
  SKILL_NAME: "Agent Optimizer by Drakon Systems",
  PLUGIN_PATH: "openclaw-plugin",
  PLUGIN_OWNER: "jarvis-drakon",
  PLUGIN_DISPLAY_NAME: "Agent Optimizer by Drakon Systems",
  PLUGIN_TOPICS: "audit,security",
  GITHUB_REPOSITORY: "Drakon-Systems-Ltd/agent-optimizer",
  SOURCE_COMMIT: COMMIT,
  WAIT_TIMEOUT_SECONDS: "1",
  POLL_SECONDS: "0",
};
// The default wait (1 s) is under the helper's retry floor, so a pending answer
// is read back once. A test that needs retries asks for a roomy budget; it ends
// as soon as a scripted answer decides.
const ROOMY = { WAIT_TIMEOUT_SECONDS: "60" };
const publishClawhub = (fx, scenario, env = {}) => runHelper(fx, CLAWHUB_HELPER, ["publish"], scenario, { ...CLAWHUB_ENV, ...env });

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
const ok = (v) => [{ exit: 0, stdout: json(v) }];
const fails = (stderr) => [{ exit: 1, stderr: `${stderr}\n` }];

const skillPublished = ok({ status: "published", slug: SLUG, version: VERSION, publicationStatus: "published" });
const pluginPublished = ok({ status: "published", name: PLUGIN, version: VERSION, publicationStatus: "published" });
// What clawhub 0.27.0 prints, with exit 0, while security scans are still running.
const skillPending = ok({ status: "pending-publication", slug: SLUG, version: VERSION, publicationStatus: "pending", attemptId: "att_1" });
const pluginPending = ok({ status: "pending-publication", name: PLUGIN, version: VERSION, publicationStatus: "pending", attemptId: "att_2" });
const skillStage = (stage, version = VERSION, slug = SLUG, retrying = false) => ({ exit: 0, stdout: json({ skill: { slug, displayName: "x" }, publication: { version, stage, retrying, updatedAt: 1 } }) });
const packageState = (state, extra = {}, version = VERSION, name = PLUGIN) => ({ exit: 0, stdout: json({ name, version, state, ...extra }) });

const saysPublished = (text, kind) => new RegExp(`==> ${kind} \\S+ published`).test(text);

// ------------------------------------------------------------------ F1: tag

for (const [label, helper] of [["clawhub", CLAWHUB_HELPER], ["npm", NPM_HELPER]]) {
  test(`${label} resolve-tag: a release tag is used as is`, () => {
    const r = runHelper(fixture(), helper, ["resolve-tag"], {}, { RELEASE_TAG: "v0.17.1", INPUT_VERSION: "" });
    assert.equal(r.status, 0, r.text);
    assert.equal(r.output, "tag=v0.17.1\nversion=0.17.1\n");
  });

  test(`${label} resolve-tag: a dispatch version becomes v<version>`, () => {
    for (const input of ["0.17.1", "v0.17.1", "1.0.0-rc.1", "0.0.0", "10.20.30", "1.2.3-0", "1.2.3-alpha-1.0a", "1.2.3-x.7.z.92"]) {
      const r = runHelper(fixture(), helper, ["resolve-tag"], {}, { RELEASE_TAG: "", INPUT_VERSION: input });
      assert.equal(r.status, 0, r.text);
      assert.match(r.output, new RegExp(`^tag=v${input.replace(/^v/, "").replaceAll(".", "\\.")}\\n`));
    }
  });

  test(`${label} resolve-tag: no version, or a non-semver one, is refused (no git-describe fallback)`, () => {
    const bad = [
      { RELEASE_TAG: "", INPUT_VERSION: "" },
      { RELEASE_TAG: "", INPUT_VERSION: "latest" },
      { RELEASE_TAG: "", INPUT_VERSION: "0.17" },
      { RELEASE_TAG: "", INPUT_VERSION: "0.17.1\nv9.9.9" },
      { RELEASE_TAG: "", INPUT_VERSION: "0.17.1 --tag x" },
      { RELEASE_TAG: "main", INPUT_VERSION: "0.17.1" },
      { RELEASE_TAG: "v0.17.1\n", INPUT_VERSION: "" },
      // Right shape, not SemVer: leading zeros and empty pre-release parts.
      { RELEASE_TAG: "v01.2.3", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.02.3", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.2.03", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.2.3-a..b", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.2.3-", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.2.3-a.", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.2.3-.a", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.2.3-01", INPUT_VERSION: "" },
      { RELEASE_TAG: "v1.2.3-rc.01", INPUT_VERSION: "" },
      { RELEASE_TAG: "", INPUT_VERSION: "01.2.3" },
      { RELEASE_TAG: "", INPUT_VERSION: "1.2.3-a..b" },
      { RELEASE_TAG: "", INPUT_VERSION: "vv1.2.3" },
      { RELEASE_TAG: "V1.2.3", INPUT_VERSION: "" },
    ];
    for (const env of bad) {
      const r = runHelper(fixture(), helper, ["resolve-tag"], {}, env);
      assert.equal(r.status, 1, `${JSON.stringify(env)} -> ${r.text}`);
      assert.match(r.text, /Refusing/);
      assert.equal(r.output, "", "no step output on refusal");
    }
  });

  test(`${label} resolve-tag: build metadata is valid SemVer but outside the tag policy, and is refused as such`, () => {
    for (const env of [{ RELEASE_TAG: "v1.2.3+build", INPUT_VERSION: "" }, { RELEASE_TAG: "v1.2.3-rc.1+build.5", INPUT_VERSION: "" }, { RELEASE_TAG: "", INPUT_VERSION: "1.2.3+20261209" }]) {
      const r = runHelper(fixture(), helper, ["resolve-tag"], {}, env);
      assert.equal(r.status, 1, `${JSON.stringify(env)} -> ${r.text}`);
      assert.match(r.text, /Refusing: .* carries build metadata/);
      assert.equal(r.output, "", "no step output on refusal");
    }
  });
}

// ------------------------------------------------- F1: manifests == version

test("clawhub verify-versions: three matching manifests pass", () => {
  const r = runHelper(fixture(), CLAWHUB_HELPER, ["verify-versions"], {}, CLAWHUB_ENV);
  assert.equal(r.status, 0, r.text);
});

test("clawhub publish: a manifest that disagrees with the version is refused before any clawhub call", () => {
  for (const drift of [{ skillVersion: "0.17.0" }, { pluginVersion: "0.17.0" }, { manifestVersion: "0.17.0" }]) {
    const fx = fixture(drift);
    const verify = runHelper(fx, CLAWHUB_HELPER, ["verify-versions"], {}, CLAWHUB_ENV);
    assert.equal(verify.status, 1, verify.text);
    assert.match(verify.text, /version mismatch/);
    const r = publishClawhub(fx, { "clawhub skill publish": skillPublished, "clawhub package publish": pluginPublished });
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, /version mismatch.*Nothing was published/s);
    assert.deepEqual(r.calls, [], "clawhub must not be called");
  }
});

test("clawhub verify-versions: only metadata.version counts; a version line anywhere else is refused before any clawhub call", () => {
  const cases = [
    ["a version under another mapping, none under metadata", skillMdWith(`name: agent-optimizer\nother:\n  version: ${VERSION}\nmetadata:\n  author: Drakon Systems`), /expected one metadata\.version line in SKILL\.md, found 0/],
    ["a version under another mapping, a different one under metadata", skillMdWith(`name: agent-optimizer\nother:\n  version: ${VERSION}\nmetadata:\n  version: 0.17.0`), /version mismatch/],
    ["a top-level version only", skillMdWith(`name: agent-optimizer\nversion: ${VERSION}\nmetadata:\n  author: Drakon Systems`), /found 0/],
    ["a version nested one level too deep", skillMdWith(`name: agent-optimizer\nmetadata:\n  build:\n    version: ${VERSION}`), /found 0/],
    ["a version inside a folded description", skillMdWith(`name: agent-optimizer\ndescription: >\n  version: ${VERSION}\nmetadata:\n  author: Drakon Systems`), /found 0/],
    ["two metadata versions", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n  version: ${VERSION}`), /found 2/],
    ["no metadata key", skillMdWith(`name: agent-optimizer\n  version: ${VERSION}`), /expected one top-level metadata key .* found 0/],
    ["two metadata keys", skillMdWith(`metadata:\n  version: ${VERSION}\nname: x\nmetadata:\n  author: y`), /expected one top-level metadata key .* found 2/],
    ["metadata written inline", skillMdWith(`name: agent-optimizer\nmetadata: { version: ${VERSION} }`), /not a block mapping/],
    ["an empty metadata version", skillMdWith("name: agent-optimizer\nmetadata:\n  version:"), /metadata\.version is empty or is not one plain or quoted word/],
    ["a metadata version of two words", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION} beta`), /not one plain or quoted word/],
    ["a second metadata key spelled with quotes", skillMdWith(`metadata:\n  version: ${VERSION}\n"metadata":\n  version: 6.6.6`), /quoted or complex top-level key/],
    ["a second metadata key spelled with single quotes", skillMdWith(`'metadata':\n  version: 6.6.6\nmetadata:\n  version: ${VERSION}`), /quoted or complex top-level key/],
    ["a complex top-level key", skillMdWith(`? metadata\n: x\nmetadata:\n  version: ${VERSION}`), /quoted or complex top-level key/],
    ["one-space children hiding the real version", skillMdWith(`metadata:\n build:\n  version: ${VERSION}\n version: 9.9.9`), /children must be indented two spaces/],
    ["four-space children", skillMdWith(`metadata:\n    author: x\n  version: ${VERSION}`), /children must be indented two spaces/],
    ["tab-indented children", skillMdWith(`metadata:\n\tversion: ${VERSION}`), /children must be indented two spaces/],
    ["no front matter", `# Skill\n\nmetadata:\n  version: ${VERSION}\n`, /no front matter on its first line/],
    ["front matter that starts later in the file", `# Skill\n\n---\nmetadata:\n  version: ${VERSION}\n---\n`, /no front matter on its first line/],
    ["front matter after a blank first line", `\n---\nmetadata:\n  version: ${VERSION}\n---\n`, /no front matter on its first line/],
    ["front matter that never closes", `---\nmetadata:\n  version: ${VERSION}\n`, /front matter is not closed/],
    ["a metadata block after the front matter has closed", `---\nname: agent-optimizer\n---\n\nmetadata:\n  version: ${VERSION}\n`, /expected one top-level metadata key .* found 0/],
  ];
  for (const [what, skillMd, why] of cases) {
    const fx = fixture({ skillMd });
    const verify = runHelper(fx, CLAWHUB_HELPER, ["verify-versions"], {}, CLAWHUB_ENV);
    assert.equal(verify.status, 1, `${what}: ${verify.text}`);
    assert.match(verify.text, why, what);
    const r = publishClawhub(fx, { "clawhub skill publish": skillPublished, "clawhub package publish": pluginPublished });
    assert.equal(r.status, 1, `${what}: ${r.text}`);
    assert.deepEqual(r.calls, [], `${what}: clawhub must not be called`);
  }
});

test("clawhub verify-versions: metadata.version is read whatever surrounds it (CRLF, quotes, comments, other mappings)", () => {
  for (const skillMd of [
    skillMdWith(`name: agent-optimizer\nother:\n  version: 9.9.9\nmetadata:\n  author: Drakon Systems\n  version: ${VERSION}\nafter:\n  version: 8.8.8`),
    skillMdWith(`metadata: # release fields\n\n  # the published version\n  version: "${VERSION}"\n  nested:\n    version: 7.7.7`),
    skillMdWith(`name: agent-optimizer\nmetadata:\n  version: '${VERSION}'`).replaceAll("\n", "\r\n"),
    skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION} # bump with package.json`),
    skillMdWith(`name: agent-optimizer\nmetadata:\n  version: "${VERSION}"   # quoted, with a comment`),
    `\uFEFF--- \nmetadata:\n  version: ${VERSION}\n---\n`,
  ]) {
    const r = runHelper(fixture({ skillMd }), CLAWHUB_HELPER, ["verify-versions"], {}, CLAWHUB_ENV);
    assert.equal(r.status, 0, r.text);
  }
});

test("clawhub verify-versions: the repo's real SKILL.md has a metadata.version this helper can read", () => {
  // Run against the real file with a version no manifest carries: the helper
  // prints what it read from each file, then refuses on the mismatch.
  const fx = fixture();
  const r = spawnSync(process.execPath, [CLAWHUB_HELPER, "verify-versions"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { PATH: fx.bin, VERSION: "0.0.0-contract-probe", SKILL_PATH: "skills/agent-optimizer", PLUGIN_PATH: "openclaw-plugin" },
  });
  const text = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 1, text);
  assert.match(text, /^skills\/agent-optimizer\/SKILL\.md: (0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/m);
  assert.match(text, /version mismatch/);
});

test("clawhub publish: files are published as tagged (nothing rewritten) and --source-commit is the checked-out commit", () => {
  const fx = fixture();
  const before = readFileSync(join(fx.work, "skills", "agent-optimizer", "SKILL.md"), "utf8");
  const r = publishClawhub(fx, { "clawhub skill publish": skillPublished, "clawhub package publish": pluginPublished }, { GITHUB_SHA: "f".repeat(40) });
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(r.ids, ["clawhub skill publish", "clawhub package publish"]);
  const skillArgs = r.calls[0].args;
  assert.equal(skillArgs[skillArgs.indexOf("--source-commit") + 1], COMMIT);
  assert.equal(skillArgs[skillArgs.indexOf("--version") + 1], VERSION);
  const pluginArgs = r.calls[1].args;
  assert.ok(pluginArgs.includes("--wait"), "plugin publish waits for publication");
  assert.equal(pluginArgs[pluginArgs.indexOf("--wait-timeout") + 1], "1");
  assert.equal(readFileSync(join(fx.work, "skills", "agent-optimizer", "SKILL.md"), "utf8"), before);
  assert.ok(saysPublished(r.text, "skill") && saysPublished(r.text, "plugin"));
  assert.match(r.text, /ClawHub publish complete/);
});

test("clawhub publish: SOURCE_COMMIT must be a full SHA", () => {
  const r = publishClawhub(fixture(), {}, { SOURCE_COMMIT: "v0.17.1" });
  assert.equal(r.status, 1, r.text);
  assert.deepEqual(r.calls, []);
});

// ------------------------------------------ F2: "published" means published

test("clawhub publish: pending output with exit 0 is not 'published' (skill); the plugin is still submitted and the run ends pending", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("pending_checks")],
    "clawhub package publish": pluginPublished,
  });
  assert.equal(r.status, 2, r.text);
  assert.ok(!saysPublished(r.text, "skill"), r.text);
  assert.ok(saysPublished(r.text, "plugin"), r.text);
  assert.doesNotMatch(r.text, /publish complete|publish failed/);
  assert.match(r.text, /==> skill \S+ is still pending/);
  assert.match(r.text, /NOT complete: skill still pending/);
  assert.equal(r.ids.at(-1), "clawhub package publish", "a pending skill does not hold the plugin back");
});

test("clawhub publish: a pending skill and a failing plugin is red (1), not pending", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("pending_checks")],
    "clawhub package publish": fails("Error: upload rejected"),
    "clawhub package publication": [packageState("absent")],
  });
  assert.equal(r.status, 1, r.text);
  assert.doesNotMatch(r.text, /publish complete/);
});

test("clawhub publish: a failed skill stops the run before the plugin", () => {
  const r = publishClawhub(fixture(), { "clawhub skill publish": skillPending, "clawhub skill publication": [skillStage("blocked")] });
  assert.equal(r.status, 1, r.text);
  assert.ok(!r.ids.includes("clawhub package publish"));
});

test("clawhub publish: a skill whose checks are being retried is pending, not failed", () => {
  for (const stage of ["checks_incomplete", "checks_failed"]) {
    const waiting = publishClawhub(fixture(), {
      "clawhub skill publish": skillPending,
      "clawhub skill publication": [skillStage(stage, VERSION, SLUG, true)],
      "clawhub package publish": pluginPublished,
    });
    assert.equal(waiting.status, 2, waiting.text);
    assert.doesNotMatch(waiting.text, /was not published/);
    const final = publishClawhub(fixture(), { "clawhub skill publish": skillPending, "clawhub skill publication": [skillStage(stage)] });
    assert.equal(final.status, 1, final.text);
    assert.match(final.text, new RegExp(`was not published \\(read-back: stage ${stage}\\)`));
  }
  const thenPublished = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("checks_incomplete", VERSION, SLUG, true), skillStage("published")],
    "clawhub package publish": pluginPublished,
  }, ROOMY);
  assert.equal(thenPublished.status, 0, thenPublished.text);
});

test("clawhub publish: stage 'unavailable' is never published; with no pending state known it ends red as unconfirmed", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": [{ exit: 0, stdout: json({ status: "submitted", slug: SLUG, version: VERSION }) }],
    "clawhub skill publication": [skillStage("unavailable")],
  });
  assert.equal(r.status, 1, r.text);
  assert.ok(!saysPublished(r.text, "skill"));
  assert.match(r.text, /could not be confirmed as published/);
  assert.ok(!r.ids.includes("clawhub package publish"));
});

// ------------- Sol F3/F5 (#39): a known pending state survives a lost read-back

const lostReadBacks = [
  ["the read-back command fails", { exit: 1, stderr: "Error: network timeout (ETIMEDOUT)\n" }],
  ["the read-back is not JSON", { exit: 0, stdout: "<html>502 Bad Gateway</html>\n" }],
  ["the read-back names another version", skillStage("published", "0.17.0")],
  ["the read-back says stage unavailable", skillStage("unavailable")],
];

test("clawhub publish: a skill the publish response reported pending stays pending when every read-back is lost; the plugin is still submitted", () => {
  for (const [what, lost] of lostReadBacks) {
    const r = publishClawhub(fixture(), {
      "clawhub skill publish": skillPending,
      "clawhub skill publication": [lost],
      "clawhub package publish": pluginPublished,
    });
    assert.equal(r.status, 2, `${what}: ${r.text}`);
    assert.ok(!saysPublished(r.text, "skill"), what);
    assert.match(r.text, /==> skill \S+ was last confirmed pending, and the registry could not be read after that/, what);
    assert.doesNotMatch(r.text, /==> skill .*(publish failed|was not published|could not be confirmed|skipping)/, what);
    assert.ok(r.ids.includes("clawhub package publish"), `${what}: a pending skill does not hold the plugin back`);
    assert.match(r.text, /NOT complete: skill still pending/, what);
  }
});

test("clawhub publish: pending seen in a read-back survives the read-backs after it being lost (pending -> unknown)", () => {
  for (const [what, lost] of lostReadBacks) {
    const r = publishClawhub(fixture(), {
      // No publication status in the publish response: "pending" is only ever seen in the first read-back.
      "clawhub skill publish": [{ exit: 0, stdout: json({ status: "submitted", slug: SLUG, version: VERSION }) }],
      "clawhub skill publication": [skillStage("pending_checks"), lost],
      "clawhub package publish": pluginPublished,
      // Read 1 at 0 s (pending), read 2 at 2 s with 6 s of budget (lost); at 4 s the budget is under the retry floor.
    }, { WAIT_TIMEOUT_SECONDS: "8", POLL_SECONDS: "2" });
    assert.equal(r.status, 2, `${what}: ${r.text}`);
    assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 2, what);
    assert.match(r.text, /==> skill \S+ was last confirmed pending/, what);
    assert.ok(r.ids.includes("clawhub package publish"), what);
  }
});

test("clawhub publish: a registry answer still ends a known pending state (pending -> unknown -> blocked is red; -> published is green)", () => {
  const lost = { exit: 1, stderr: "Error: network timeout (ETIMEDOUT)\n" };
  const blocked = publishClawhub(fixture(), { "clawhub skill publish": skillPending, "clawhub skill publication": [skillStage("pending_checks"), lost, skillStage("blocked")] }, ROOMY);
  assert.equal(blocked.status, 1, blocked.text);
  assert.match(blocked.text, /was not published \(read-back: stage blocked\)/);
  assert.ok(!blocked.ids.includes("clawhub package publish"));
  const published = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [lost, lost, skillStage("published")],
    "clawhub package publish": pluginPublished,
  }, ROOMY);
  assert.equal(published.status, 0, published.text);
  assert.match(published.text, /==> skill \S+ published \(read-back: stage published\)/);
});

test("clawhub publish: a plugin reported pending with exit 0 stays pending when its read-back is lost", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPublished,
    "clawhub package publish": pluginPending,
    "clawhub package publication": fails("Error: network timeout (ETIMEDOUT)"),
  });
  assert.equal(r.status, 2, r.text);
  assert.ok(!saysPublished(r.text, "plugin"), r.text);
  assert.match(r.text, /==> plugin \S+ was last confirmed pending/);
  assert.doesNotMatch(r.text, /publish complete|publish failed/);
});

test("clawhub publish: 'pending' or 'published' words in a lost read-back's text grant nothing", () => {
  // Never pending by any registry answer: the words alone must not make it pending, published or skipped.
  const wordy = { exit: 1, stdout: "Attempt att_1 is still pending. Already published.\n", stderr: "Error: Timed out; attempt is still pending\n" };
  const afterOk = publishClawhub(fixture(), {
    "clawhub skill publish": [{ exit: 0, stdout: "Submitted. publicationStatus: pending (already published)\n" }],
    "clawhub skill publication": [wordy],
  });
  assert.equal(afterOk.status, 1, afterOk.text);
  assert.match(afterOk.text, /could not be confirmed as published/);
  assert.doesNotMatch(afterOk.text, /==> skill .*(last confirmed pending|still pending|skipping)/);
  assert.ok(!saysPublished(afterOk.text, "skill"));
  assert.ok(!afterOk.ids.includes("clawhub package publish"));
});

// ------------------------- Sol F4/F5 (#39): the wait is a budget for read-backs

test("clawhub publish: a read-back still running at the deadline is cut off there, and the known pending state stands", () => {
  // The slow answer would say "published" 30 s in. The wait is 6 s.
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("pending_checks"), { ...skillStage("published"), sleepMs: 30_000 }],
    "clawhub package publish": pluginPublished,
  }, { WAIT_TIMEOUT_SECONDS: "6" });
  assert.equal(r.status, 2, r.text);
  assert.ok(!saysPublished(r.text, "skill"), r.text);
  assert.match(r.text, /==> skill \S+ is still pending after 6s \(read-back: stage pending_checks\)/, "the cut-off read is not an observation: the last real one stands");
  assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 2, "no read-back is started after the deadline");
  assert.ok(r.ms < 20_000, `the 6 s wait must not stretch to the slow read-back (took ${r.ms} ms)`);
  assert.ok(r.ids.includes("clawhub package publish"));
});

test("clawhub publish: no read-back retry starts with less than the retry floor left, so none is spawned only to be cut off", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("pending_checks")],
    "clawhub package publish": pluginPublished,
  }, { WAIT_TIMEOUT_SECONDS: "3", POLL_SECONDS: "0" });
  assert.equal(r.status, 2, r.text);
  assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 1, "3 s is under the floor: one read-back, no retries");
  assert.doesNotMatch(r.text, /did not complete/, "no cut-off read-back in the log");
  assert.match(r.text, /==> skill \S+ is still pending after 3s/);
});

test("clawhub publish: no read-back retry starts once the wait is spent in the poll sleep", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("pending_checks")],
    "clawhub package publish": pluginPublished,
  }, { WAIT_TIMEOUT_SECONDS: "1", POLL_SECONDS: "30" });
  assert.equal(r.status, 2, r.text);
  assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 1, "the sleep used the whole budget: exactly one read-back");
  assert.match(r.text, /==> skill \S+ is still pending after 1s/);
  assert.ok(r.ms < 15_000, `took ${r.ms} ms`);
});

test("clawhub publish: after the plugin's own --wait has used the budget, an exit-0 'pending' gets one read-back, not a second wait", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPublished,
    "clawhub package publish": [{ ...pluginPending[0], sleepMs: 1500 }],
    "clawhub package publication": [packageState("pending", { stage: "checks" })],
  }, { WAIT_TIMEOUT_SECONDS: "1" });
  assert.equal(r.status, 2, r.text);
  assert.equal(r.ids.filter((id) => id === "clawhub package publication").length, 1);
  assert.match(r.text, /==> plugin \S+ is still pending/);
});

test("clawhub publish: a missing plugin setting is refused before the skill is published", () => {
  for (const name of ["PLUGIN_OWNER", "PLUGIN_DISPLAY_NAME", "PLUGIN_TOPICS", "SKILL_NAME", "GITHUB_REPOSITORY"]) {
    const r = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": pluginPublished }, { [name]: "" });
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, new RegExp(`Refusing: ${name} is not set`));
    assert.deepEqual(r.calls, [], "clawhub must not be called");
  }
});

test("clawhub publish: pending output with exit 0 is not 'published' (plugin)", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPublished,
    "clawhub package publish": pluginPending,
    "clawhub package publication": [packageState("pending", { stage: "checks", attemptId: "att_2" })],
  });
  assert.equal(r.status, 2, r.text);
  assert.ok(saysPublished(r.text, "skill"));
  assert.ok(!saysPublished(r.text, "plugin"), r.text);
  assert.doesNotMatch(r.text, /publish complete|publish failed/);
  assert.match(r.text, /plugin \S+ is still pending/);
});

test("clawhub publish: exit 0 with no publication status at all is not 'published' either", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": [{ exit: 0, stdout: "Update submitted; publication status was not reported.\n" }],
    "clawhub skill publication": fails("Skill not found or unavailable to this account."),
  });
  assert.equal(r.status, 1, r.text);
  assert.ok(!saysPublished(r.text, "skill"), r.text);
  assert.match(r.text, /could not be confirmed as published/);
});

test("clawhub publish: a pending skill that the registry then reports published goes on to the plugin", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("pending_checks"), skillStage("finalizing"), skillStage("published")],
    "clawhub package publish": pluginPublished,
  }, ROOMY);
  assert.equal(r.status, 0, r.text);
  assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 3);
  assert.match(r.text, /==> skill \S+ published \(read-back: stage published\)/);
});

test("clawhub publish: a pending skill whose checks then fail is red, not pending", () => {
  const r = publishClawhub(fixture(), { "clawhub skill publish": skillPending, "clawhub skill publication": [skillStage("pending_checks"), skillStage("blocked")] }, ROOMY);
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, /was not published \(read-back: stage blocked\)/);
});

test("clawhub publish: the CLI's own wait timing out is 'pending', not 'failed' and not 'published'", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPublished,
    "clawhub package publish": fails(`Error: Timed out after 1s waiting for ClawHub to publish ${PLUGIN}@${VERSION}. Attempt att_2 is still pending.`),
    "clawhub package publication": [packageState("pending", { stage: "checks", attemptId: "att_2" })],
  });
  assert.equal(r.status, 2, r.text);
  assert.ok(!saysPublished(r.text, "plugin"));
  assert.doesNotMatch(r.text, /==> plugin .* publish failed/);
  assert.match(r.text, /==> plugin \S+ is still pending/);
});

test("clawhub publish: the CLI's own wait timing out with the read-back lost is UNCONFIRMED and red; its 'still pending' text grants nothing", () => {
  const timedOut = fails(`Error: Timed out after 1s waiting for ClawHub to publish ${PLUGIN}@${VERSION}. Attempt att_2 is still pending.`);
  for (const lost of [fails("Error: network timeout (ETIMEDOUT)"), [{ exit: 0, stdout: "still pending; already published\n" }], [packageState("published", {}, "0.17.0")]]) {
    const r = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": timedOut, "clawhub package publication": lost });
    assert.equal(r.status, 1, r.text);
    assert.ok(!saysPublished(r.text, "plugin"));
    assert.match(r.text, /==> plugin \S+ is UNCONFIRMED: the publish command failed and the registry gave no readable answer for this version in 3 tries/);
    assert.doesNotMatch(r.text, /==> plugin .*(publish failed|skipping|is still pending)/, "not worded as a definitive failure, a skip or a pending state");
    assert.doesNotMatch(r.text, /publish complete/);
    assert.equal(r.ids.filter((id) => id === "clawhub package publication").length, 3, "bounded: 3 read-backs");
  }
});

test("clawhub publish: a rejected skill whose read-back cannot say 'absent' is UNCONFIRMED after exactly 3 spaced tries, and stops the run", () => {
  // The tries also share one 60 s read-back budget in the helper; that bound is not driven here (it would take a minute).
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": fails("Error: upload rejected"),
    "clawhub skill publication": fails("Skill not found or unavailable to this account."),
  }, { POLL_SECONDS: "1" });
  assert.equal(r.status, 1, r.text);
  assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 3);
  assert.match(r.text, /==> skill \S+ is UNCONFIRMED: .* Either this version is not on ClawHub or the registry could not be read/);
  assert.ok(!r.ids.includes("clawhub package publish"), "an unconfirmed skill stops the run");
  assert.ok(r.ms < 20_000, `took ${r.ms} ms`);
});

test("clawhub publish: after a failed publish command a lost read-back is retried, and the registry's answer then decides", () => {
  const lost = { exit: 1, stderr: "Error: network timeout (ETIMEDOUT)\n" };
  const timedOut = fails(`Error: Timed out after 1s waiting for ClawHub to publish ${PLUGIN}@${VERSION}. Attempt att_2 is still pending.`);
  const pending = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": timedOut, "clawhub package publication": [lost, packageState("pending", { stage: "checks" })] });
  assert.equal(pending.status, 2, pending.text);
  assert.match(pending.text, /==> plugin \S+ is still pending \(read-back: state pending \(checks\)\)/);
  const published = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": timedOut, "clawhub package publication": [lost, lost, packageState("published")] });
  assert.equal(published.status, 0, published.text);
  assert.match(published.text, /==> plugin \S+ is already on ClawHub \(read-back: state published\); skipping/);
  const absent = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": timedOut, "clawhub package publication": [lost, packageState("absent")] });
  assert.equal(absent.status, 1, absent.text);
  assert.match(absent.text, /==> plugin \S+ publish failed \(read-back: state absent\)/);
});

// ------- Successor to #39, S1: the direct publish answer counts only when it
// names this artifact and this version. One that does not decides nothing.

const count = (r, id) => r.ids.filter((x) => x === id).length;
const directPublished = (text, kind) => new RegExp(`==> ${kind} \\S+ published\\.`).test(text);
const NOT_NAMED = /the publish response did not name this artifact and version/;
// Each answer is what a publish could print with exit 0, about something else.
const otherSkillAnswers = [
  ["another version", { slug: SLUG, version: "0.17.0" }],
  ["another slug", { slug: "someone-elses-skill", version: VERSION }],
  ["no version", { slug: SLUG }],
  ["no slug", { version: VERSION }],
  ["a version that is not a string", { slug: SLUG, version: 0.17 }],
  ["a slug that is a list holding the slug", { slug: [SLUG], version: VERSION }],
  ["a longer version with this one as its start", { slug: SLUG, version: `${VERSION}-rc.1` }],
];
const otherPluginAnswers = [
  ["another name", { name: "@someone/else", version: VERSION }],
  ["another version", { name: PLUGIN, version: "0.17.0" }],
  ["no name", { version: VERSION }],
  ["no version", { name: PLUGIN }],
  ["the skill's slug field instead of a name", { slug: PLUGIN, version: VERSION }],
  ["a version that is not a string", { name: PLUGIN, version: 0.17 }],
  ["a name that is a list holding the name", { name: [PLUGIN], version: VERSION }],
  ["a longer version with this one as its start", { name: PLUGIN, version: `${VERSION}-rc.1` }],
];
// Exit 0 with JSON that is not an object. Nothing in it can name an artifact.
const notAnObject = (matching) => [
  ["null", null],
  ["a list holding an answer that would match", [matching]],
  ["a bare string", "published"],
];

for (const [what, fields] of otherSkillAnswers) {
  test(`clawhub publish: a direct 'published' that does not name this skill and version is not counted; one read-back decides (${what})`, () => {
    const direct = ok({ status: "published", ...fields, publicationStatus: "published" });
    const green = publishClawhub(fixture(), { "clawhub skill publish": direct, "clawhub skill publication": [skillStage("published")], "clawhub package publish": pluginPublished });
    assert.equal(green.status, 0, green.text);
    assert.ok(!directPublished(green.text, "skill"), "no 'published' line from the direct answer");
    assert.match(green.text, NOT_NAMED);
    assert.match(green.text, /==> skill \S+ published \(read-back: stage published\)/);
    assert.equal(count(green, "clawhub skill publication"), 1, "one read-back");

    const red = publishClawhub(fixture(), { "clawhub skill publish": direct, "clawhub skill publication": [skillStage("blocked")], "clawhub package publish": pluginPublished });
    assert.equal(red.status, 1, red.text);
    assert.ok(!saysPublished(red.text, "skill"), red.text);
    assert.match(red.text, /==> skill \S+ was not published \(read-back: stage blocked\)/);
    assert.equal(count(red, "clawhub skill publication"), 1, "one read-back");
    assert.ok(!red.ids.includes("clawhub package publish"), "the plugin is not submitted after a failed skill");
  });

  test(`clawhub publish: a direct 'pending' that does not name this skill and version is not a known pending state; lost read-backs end red (1), not pending (2) (${what})`, () => {
    const r = publishClawhub(fixture(), {
      "clawhub skill publish": ok({ status: "pending-publication", ...fields, publicationStatus: "pending", attemptId: "att_1" }),
      "clawhub skill publication": fails("Error: network timeout (ETIMEDOUT)"),
      "clawhub package publish": pluginPublished,
    });
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, NOT_NAMED);
    assert.match(r.text, /==> skill \S+ could not be confirmed as published/);
    assert.doesNotMatch(r.text, /last confirmed pending|still pending/);
    assert.ok(!r.ids.includes("clawhub package publish"), "the plugin is not submitted after an unconfirmed skill");
  });
}

for (const [what, fields] of otherPluginAnswers) {
  test(`clawhub publish: a direct 'published' that does not name this plugin and version is not counted; one read-back decides (${what})`, () => {
    const direct = ok({ status: "published", ...fields, publicationStatus: "published" });
    const green = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": direct, "clawhub package publication": [packageState("published")] });
    assert.equal(green.status, 0, green.text);
    assert.ok(!directPublished(green.text, "plugin"), "no 'published' line from the direct answer");
    assert.match(green.text, NOT_NAMED);
    assert.match(green.text, /==> plugin \S+ published \(read-back: state published\)/);
    assert.equal(count(green, "clawhub package publication"), 1, "one read-back");

    const red = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": direct, "clawhub package publication": [packageState("absent")] });
    assert.equal(red.status, 1, red.text);
    assert.ok(!saysPublished(red.text, "plugin"), red.text);
    assert.match(red.text, /==> plugin \S+ was not published \(read-back: state absent\)/);
    assert.doesNotMatch(red.text, /publish complete/);
    assert.equal(count(red, "clawhub package publication"), 1, "one read-back");
  });

  test(`clawhub publish: a direct 'pending' that does not name this plugin and version is not a known pending state; a lost read-back ends red (1), not pending (2) (${what})`, () => {
    const r = publishClawhub(fixture(), {
      "clawhub skill publish": skillPublished,
      "clawhub package publish": ok({ status: "pending-publication", ...fields, publicationStatus: "pending", attemptId: "att_2" }),
      "clawhub package publication": fails("Error: network timeout (ETIMEDOUT)"),
    });
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, NOT_NAMED);
    assert.match(r.text, /==> plugin \S+ could not be confirmed as published/);
    assert.doesNotMatch(r.text, /last confirmed pending|still pending|publish complete/);
  });
}

for (const [what, value] of notAnObject({ status: "published", slug: SLUG, version: VERSION, publicationStatus: "published" })) {
  test(`clawhub publish: a skill publish answer that is not a JSON object is not counted; one read-back decides (${what})`, () => {
    const green = publishClawhub(fixture(), { "clawhub skill publish": ok(value), "clawhub skill publication": [skillStage("published")], "clawhub package publish": pluginPublished });
    assert.equal(green.status, 0, green.text);
    assert.ok(!directPublished(green.text, "skill"), green.text);
    assert.equal(count(green, "clawhub skill publication"), 1, "one read-back");
    const red = publishClawhub(fixture(), { "clawhub skill publish": ok(value), "clawhub skill publication": fails("Error: network timeout (ETIMEDOUT)"), "clawhub package publish": pluginPublished });
    assert.equal(red.status, 1, red.text);
    assert.match(red.text, /==> skill \S+ could not be confirmed as published/);
    assert.doesNotMatch(red.text, /TypeError|last confirmed pending/);
  });
}

for (const [what, value] of notAnObject({ status: "published", name: PLUGIN, version: VERSION, publicationStatus: "published" })) {
  test(`clawhub publish: a plugin publish answer that is not a JSON object is not counted; one read-back decides (${what})`, () => {
    const green = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": ok(value), "clawhub package publication": [packageState("published")] });
    assert.equal(green.status, 0, green.text);
    assert.ok(!directPublished(green.text, "plugin"), green.text);
    assert.equal(count(green, "clawhub package publication"), 1, "one read-back");
    const red = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": ok(value), "clawhub package publication": fails("Error: network timeout (ETIMEDOUT)") });
    assert.equal(red.status, 1, red.text);
    assert.match(red.text, /==> plugin \S+ could not be confirmed as published/);
    assert.doesNotMatch(red.text, /TypeError|last confirmed pending|publish complete/);
  });
}

test("clawhub publish: exit 0 with no JSON answer is logged as 'not reported', not as an answer about another artifact", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": [{ exit: 0, stdout: "Update submitted; publication status was not reported.\n" }],
    "clawhub skill publication": [skillStage("published")],
    "clawhub package publish": pluginPublished,
  });
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /submitted, publication status "not reported"/);
  assert.doesNotMatch(r.text, NOT_NAMED);
  assert.equal(count(r, "clawhub skill publication"), 1, "one read-back");
});

test("clawhub publish: after a direct answer that is not counted, a registry read-back that says pending is still pending (2)", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": ok({ status: "published", slug: SLUG, version: "0.17.0", publicationStatus: "published" }),
    "clawhub skill publication": [skillStage("pending_checks")],
    "clawhub package publish": pluginPublished,
  });
  assert.equal(r.status, 2, r.text);
  assert.ok(!saysPublished(r.text, "skill"), r.text);
  assert.match(r.text, /==> skill \S+ is still pending/);
});

// Guards, green before and after S1: an answer that does name the artifact and
// version keeps its weight.
test("clawhub publish: a direct 'published' naming this artifact and version is taken with no read-back (skill and plugin)", () => {
  // No read-back is scripted: the stub would exit 97 and log the call.
  const r = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": pluginPublished });
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(r.ids, ["clawhub skill publish", "clawhub package publish"], "zero read-backs");
  assert.ok(directPublished(r.text, "skill") && directPublished(r.text, "plugin"), r.text);
  assert.doesNotMatch(r.text, NOT_NAMED);
});

test("clawhub publish: a direct 'pending' naming this artifact and version still ends pending (2) after lost read-backs (skill and plugin)", () => {
  const lost = fails("Error: network timeout (ETIMEDOUT)");
  const skill = publishClawhub(fixture(), { "clawhub skill publish": skillPending, "clawhub skill publication": lost, "clawhub package publish": pluginPublished });
  assert.equal(skill.status, 2, skill.text);
  assert.match(skill.text, /==> skill \S+ was last confirmed pending/);
  assert.doesNotMatch(skill.text, NOT_NAMED);
  const plugin = publishClawhub(fixture(), { "clawhub skill publish": skillPublished, "clawhub package publish": pluginPending, "clawhub package publication": lost });
  assert.equal(plugin.status, 2, plugin.text);
  assert.match(plugin.text, /==> plugin \S+ was last confirmed pending/);
  assert.doesNotMatch(plugin.text, NOT_NAMED);
});

// ------- Successor to #39, S2: the pending line does not promise the outcome

test("clawhub publish: a pending skill then a failed plugin ends 1, and no line says the run will end pending", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPending,
    "clawhub skill publication": [skillStage("pending_checks")],
    "clawhub package publish": fails("Error: upload rejected"),
    "clawhub package publication": [packageState("absent")],
  });
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, /The skill is pending; the plugin is still submitted\./);
  assert.doesNotMatch(r.text, /will end pending/);
  assert.doesNotMatch(r.text, /NOT complete|publish complete/);
});

// ---------------- #39 final repair T1: a release run is bound to the event commit

const EVENT_SHA = "a".repeat(40);
const MOVED_SHA = "b".repeat(40);
const gitHead = (sha) => ({ "git rev-parse HEAD": [{ exit: 0, stdout: `${sha}\n` }] });
const bothPublished = { "clawhub skill publish": skillPublished, "clawhub package publish": pluginPublished };
const clawhubCalls = (r) => r.ids.filter((id) => id.startsWith("clawhub "));
const releaseEnv = (sha = EVENT_SHA) => ({ GITHUB_EVENT_NAME: "release", GITHUB_SHA: sha });

test("clawhub release run: a checkout that is not the release event's commit is refused in verify-versions and in publish, with no clawhub call", () => {
  // The tag was moved after the release event: the tag checkout resolved to MOVED_SHA.
  const verify = runHelper(fixture(), CLAWHUB_HELPER, ["verify-versions"], gitHead(MOVED_SHA), { ...CLAWHUB_ENV, ...releaseEnv() });
  assert.equal(verify.status, 1, verify.text);
  assert.match(verify.text, new RegExp(`the checked-out commit is ${MOVED_SHA}, but the release event is for commit ${EVENT_SHA}`));
  assert.doesNotMatch(verify.text, /SKILL\.md: /, "refused before any manifest is read");

  // The workflow passes SOURCE_COMMIT=$(git rev-parse HEAD), so on a moved tag it is the moved commit too.
  const publish = publishClawhub(fixture(), { ...gitHead(MOVED_SHA), ...bothPublished }, { ...releaseEnv(), SOURCE_COMMIT: MOVED_SHA });
  assert.equal(publish.status, 1, publish.text);
  assert.match(publish.text, /but the release event is for commit a{40}.*Nothing was published/s);
  assert.deepEqual(clawhubCalls(publish), [], "clawhub must not be called");
  assert.ok(!saysPublished(publish.text, "skill") && !saysPublished(publish.text, "plugin"));

  // A SOURCE_COMMIT that is not the event's commit is refused even when the checkout is.
  const source = publishClawhub(fixture(), { ...gitHead(EVENT_SHA), ...bothPublished }, { ...releaseEnv(), SOURCE_COMMIT: MOVED_SHA });
  assert.equal(source.status, 1, source.text);
  assert.match(source.text, new RegExp(`SOURCE_COMMIT is ${MOVED_SHA}, but the release event is for commit ${EVENT_SHA}`));
  assert.doesNotMatch(source.text, /The tag does not point/, "the tag is not blamed when the checkout is right");
  assert.deepEqual(clawhubCalls(source), []);
});

test("clawhub release run: no GITHUB_SHA, or a checkout that cannot be read, is refused with no clawhub call", () => {
  for (const sha of ["", "main", "a".repeat(39)]) {
    const env = { ...CLAWHUB_ENV, GITHUB_EVENT_NAME: "release", GITHUB_SHA: sha, SOURCE_COMMIT: EVENT_SHA };
    const verify = runHelper(fixture(), CLAWHUB_HELPER, ["verify-versions"], gitHead(EVENT_SHA), env);
    assert.equal(verify.status, 1, verify.text);
    assert.match(verify.text, /release run but GITHUB_SHA is not set to a full commit SHA/);
    const publish = runHelper(fixture(), CLAWHUB_HELPER, ["publish"], { ...gitHead(EVENT_SHA), ...bothPublished }, env);
    assert.equal(publish.status, 1, publish.text);
    assert.deepEqual(clawhubCalls(publish), []);
  }
  // git fails (unscripted: the stub exits 97), or prints something that is not a commit.
  for (const git of [{}, { "git rev-parse HEAD": [{ exit: 0, stdout: "HEAD\n" }] }, { "git rev-parse HEAD": [{ exit: 128, stdout: `${EVENT_SHA}\n` }] }]) {
    const verify = runHelper(fixture(), CLAWHUB_HELPER, ["verify-versions"], git, { ...CLAWHUB_ENV, ...releaseEnv() });
    assert.equal(verify.status, 1, verify.text);
    assert.match(verify.text, /checked-out commit could not be read/);
    const publish = publishClawhub(fixture(), { ...git, ...bothPublished }, { ...releaseEnv(), SOURCE_COMMIT: EVENT_SHA });
    assert.equal(publish.status, 1, publish.text);
    assert.deepEqual(clawhubCalls(publish), []);
  }
});

test("clawhub release run: a checkout that is the release event's commit passes both subcommands", () => {
  const verify = runHelper(fixture(), CLAWHUB_HELPER, ["verify-versions"], gitHead(EVENT_SHA), { ...CLAWHUB_ENV, ...releaseEnv() });
  assert.equal(verify.status, 0, verify.text);
  assert.deepEqual(verify.ids, ["git rev-parse HEAD"]);
  const publish = publishClawhub(fixture(), { ...gitHead(EVENT_SHA), ...bothPublished }, { ...releaseEnv(), SOURCE_COMMIT: EVENT_SHA });
  assert.equal(publish.status, 0, publish.text);
  assert.deepEqual(publish.ids, ["git rev-parse HEAD", "clawhub skill publish", "clawhub package publish"], "the commit is checked before the first clawhub call");
  const skillArgs = publish.calls[1].args;
  assert.equal(skillArgs[skillArgs.indexOf("--source-commit") + 1], EVENT_SHA);
});

test("clawhub dispatch run: the tag is looked up by name and is not bound to GITHUB_SHA", () => {
  // On workflow_dispatch GITHUB_SHA is the branch head the run was started from, not the tag.
  for (const event of ["workflow_dispatch", undefined]) {
    const env = { GITHUB_SHA: EVENT_SHA, SOURCE_COMMIT: MOVED_SHA, ...(event ? { GITHUB_EVENT_NAME: event } : {}) };
    const verify = runHelper(fixture(), CLAWHUB_HELPER, ["verify-versions"], {}, { ...CLAWHUB_ENV, ...env });
    assert.equal(verify.status, 0, verify.text);
    assert.deepEqual(verify.ids, [], "git is not asked on a dispatch run");
    const publish = publishClawhub(fixture(), bothPublished, env);
    assert.equal(publish.status, 0, publish.text);
    assert.deepEqual(publish.ids, ["clawhub skill publish", "clawhub package publish"]);
    assert.equal(publish.calls[0].args[publish.calls[0].args.indexOf("--source-commit") + 1], MOVED_SHA);
  }
});

// ------- #39 final repair T2: nothing a YAML reader would read differently passes

test("clawhub verify-versions: a version a YAML reader would read differently is refused before any clawhub call", () => {
  const cases = [
    // The two shapes from the review. A YAML reader gives "0.17.1 beta" for the first and 9.9.9 for the next two.
    ["a continuation line under the version", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n    beta`), /followed by a deeper-indented line/],
    ["a continuation line under the version, after a blank line", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n\n    beta\n  author: x`), /followed by a deeper-indented line/],
    ["a quoted duplicate key after the version", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n  "version": 9.9.9`), /quoted or complex child key/],
    ["a quoted duplicate key before the version", skillMdWith(`name: agent-optimizer\nmetadata:\n  "version": 9.9.9\n  version: ${VERSION}`), /quoted or complex child key/],
    ["a single-quoted duplicate key", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n  'version': 9.9.9`), /quoted or complex child key/],
    ["a complex child key", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n  ? version\n  : 9.9.9`), /quoted or complex child key/],
    ["a child line that is not a key", skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n  - 9.9.9`), /not a plain "key:" line/],
    // A value that runs past its own line can hold the version line as text: a YAML reader then sees no metadata.version.
    ["a quoted sibling value that runs over the version line", skillMdWith(`name: agent-optimizer\nmetadata:\n  author: "Drakon\n  version: ${VERSION}\n  category: devtools"`), /not one simple value closed on this line/],
    ["a single-quoted sibling value that runs over the version line", skillMdWith(`name: agent-optimizer\nmetadata:\n  author: 'Drakon\n  version: ${VERSION}\n  category: devtools'`), /not one simple value closed on this line/],
    ["a quoted list item, deeper in metadata, that runs over the version line", skillMdWith(`name: agent-optimizer\nmetadata:\n  tags:\n    - "cli\n  version: ${VERSION}\n    end"`), /not one simple value closed on this line/],
    ["a quoted top-level value that runs over the metadata block", skillMdWith(`name: "agent-optimizer\nmetadata:\n  version: ${VERSION}\nlicense: x"`), /not one simple value closed on this line/],
    ["a quoted value under an earlier key that runs over the metadata block", skillMdWith(`install:\n  note: "npm\nmetadata:\n  version: ${VERSION}\nlicense: x"`), /not one simple value closed on this line/],
    ["a flow sequence that runs over the version line", skillMdWith(`name: agent-optimizer\nmetadata:\n  tags: [cli,\n  version: ${VERSION}\n  ]`), /not one simple value closed on this line/],
    ["a flow mapping that runs over the version line", skillMdWith(`name: agent-optimizer\nmetadata:\n  extra: {a: b,\n  version: ${VERSION}\n  }`), /not one simple value closed on this line/],
    ["a quoted value on its own line that runs over the version line", skillMdWith(`name: agent-optimizer\nmetadata:\n  author:\n    "Drakon\n  version: ${VERSION}\n    Systems"`), /not one simple value closed on this line/],
    ["an anchored value hiding an open quote", skillMdWith(`name: agent-optimizer\nmetadata:\n  author: &a "Drakon\n  version: ${VERSION}\n  category: devtools"`), /an anchor, an alias or a tag/],
    ["a tagged value hiding an open quote", skillMdWith(`name: agent-optimizer\nmetadata:\n  author: !!str "Drakon\n  version: ${VERSION}\n  category: devtools"`), /an anchor, an alias or a tag/],
    ["a quote opened after a block scalar has ended", skillMdWith(`name: agent-optimizer\nmetadata:\n  tags:\n    - note: >\n        text\n      other: "x\n  version: ${VERSION}\n  y: z"`), /not one simple value closed on this line/],
    // Line breaks and blanks a YAML reader honours and a split on LF does not.
    ["a lone carriage return that opens a quote", skillMdWith(`name: a\nkey: "op\ren\nmetadata:\n  version: ${VERSION}\nlicense: x"`), /a control character, a lone carriage return or a non-ASCII space or line break/],
    ["a lone carriage return that hides a second metadata block", skillMdWith(`metadata:\n  version: ${VERSION}\ninstall: x # c\rmetadata:\r  version: 9.9.9`), /a control character, a lone carriage return/],
    ["a NEL line break", skillMdWith(`name: a\nkey: "op\u0085en\nmetadata:\n  version: ${VERSION}\nlicense: x"`), /a control character, a lone carriage return/],
    ["a U+2028 line break", skillMdWith(`name: a\nkey: "op\u2028en\nmetadata:\n  version: ${VERSION}\nlicense: x"`), /a control character, a lone carriage return/],
    ["a continuation line hidden behind a no-break space", skillMdWith(`metadata:\n  version: ${VERSION}\n    \u00a0# 9.9.9\n  author: x`), /non-ASCII space or line break/],
    ["a continuation line that is only a no-break space", skillMdWith(`metadata:\n  version: ${VERSION}\n    \u00a0\n  author: x`), /non-ASCII space or line break/],
    ["a byte order mark inside the front matter", skillMdWith(`metadata:\n  version: ${VERSION}\n    \uFEFF\n  author: x`), /non-ASCII space or line break/],
    // A front matter that is not a mapping of plain keys.
    ["a root folded scalar", skillMdWith(`>\nmetadata:\n  version: ${VERSION}`), /top-level line that is not a plain "key:" line/],
    ["a root literal scalar", skillMdWith(`|\nmetadata:\n  version: ${VERSION}`), /top-level line that is not a plain "key:" line/],
    ["a top-level list item", skillMdWith(`metadata:\n  version: ${VERSION}\n- x`), /top-level line that is not a plain "key:" line/],
    ["a block scalar line indented less than its first line", skillMdWith(`name: agent-optimizer\nmetadata:\n  note: >\n      text\n    "x\n  version: ${VERSION}`), /indented less than its first line/],
  ];
  for (const [what, skillMd, why] of cases) {
    const fx = fixture({ skillMd });
    const verify = runHelper(fx, CLAWHUB_HELPER, ["verify-versions"], {}, CLAWHUB_ENV);
    assert.equal(verify.status, 1, `${what}: ${verify.text}`);
    assert.match(verify.text, why, what);
    assert.doesNotMatch(verify.text, /version mismatch/, `${what}: refused for its shape, not by luck of the value read`);
    const r = publishClawhub(fx, bothPublished);
    assert.equal(r.status, 1, `${what}: ${r.text}`);
    assert.deepEqual(r.calls, [], `${what}: clawhub must not be called`);
  }
});

test("clawhub verify-versions: quotes inside block scalars, and quoted or flow values that close on their line, are still read", () => {
  for (const skillMd of [
    skillMdWith(`name: agent-optimizer\ndescription: >\n  It's a "tool" [for {audits\nmetadata:\n  author: "Drakon Systems" # quoted\n  version: ${VERSION}\n  tags: [cli, devtools]\n  extra: {a: b}\n  openclaw:\n    note: |\n      the user's "keys\n\n      more\n    network:\n      - "HTTPS POST: per activation"\n      - 'single'\n      - plain it's fine\ninstall:\n  minVersion: "20"`),
    skillMdWith(`name: agent-optimizer\nmetadata:\n  version: ${VERSION}\n  tags:\n    - cli`),
    // Block scalar headers with trailing spaces, a key with a space in it, and a list item at its key's own indent.
    skillMdWith(`description: >   \n  "It is a tool\nmetadata:\n  openclaw:\n    my key: >\n      "quoted text\n    notes:\n    - >\n      'tis text\n    - |  \n      "more\n  note: |  \n    "text\n  version: ${VERSION}`),
  ]) {
    const r = runHelper(fixture({ skillMd }), CLAWHUB_HELPER, ["verify-versions"], {}, CLAWHUB_ENV);
    assert.equal(r.status, 0, r.text);
  }
});

// ---- #39 final repair T3: the failed-publish retry is checked against the floor right before it runs

test("clawhub publish: after a failed publish, no read-back retry is started when it could only start at the retry floor or under it", { timeout: 120_000 }, () => {
  // This test takes about 50 s: the helper's failed-path budget is a fixed 60 s and is not shortened for tests.
  // The first read-back is lost after 50 s, leaving about 10 s. A retry is due one poll interval (30 s) later,
  // which does not fit above the 5 s floor. Sleeping up to the floor instead would start the retry with the
  // floor less the timer's overshoot, only for it to be cut off: so none is started.
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": fails("Error: upload rejected"),
    "clawhub skill publication": [{ exit: 1, stderr: "Error: network timeout (ETIMEDOUT)\n", sleepMs: 50_000 }],
  }, { POLL_SECONDS: "30" });
  assert.equal(r.status, 1, r.text);
  assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 1, "one read-back; no retry under the floor");
  assert.doesNotMatch(r.text, /did not complete/, "no read-back was started only to be cut off");
  assert.match(r.text, /==> skill \S+ is UNCONFIRMED: .* in 1 try /);
  assert.ok(!r.ids.includes("clawhub package publish"));
});

// --------------------------------------- F3: skip only on a confirmed match

test("clawhub publish: 'publisher name already exists under another account' fails", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": skillPublished,
    "clawhub package publish": fails("Error: publisher name already exists under another account"),
    "clawhub package publication": [packageState("absent")],
  });
  assert.equal(r.status, 1, r.text);
  assert.doesNotMatch(r.text, /skipping|publish complete/);
  assert.match(r.text, /==> plugin \S+ publish failed \(read-back: state absent\)/);
});

test("clawhub publish: 'already exists' text with no confirming read-back fails (skill)", () => {
  for (const readBack of [
    fails("Skill not found or unavailable to this account."),
    [skillStage("published", "0.17.0")], // another version
    [skillStage("published", VERSION, "someone-elses-skill")], // another slug
    [{ exit: 0, stdout: "Published\n" }], // not a JSON read-back
  ]) {
    const r = publishClawhub(fixture(), { "clawhub skill publish": fails("Error: Version already exists"), "clawhub skill publication": readBack });
    assert.equal(r.status, 1, r.text);
    assert.doesNotMatch(r.text, /skipping/);
    assert.ok(!r.ids.includes("clawhub package publish"));
  }
});

test("clawhub publish: a confirmed same-version read-back skips (skill and plugin)", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": fails("Error: Version already exists"),
    "clawhub skill publication": [skillStage("published")],
    "clawhub package publish": fails("Error: Version already exists"),
    "clawhub package publication": [packageState("published")],
  });
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /==> skill \S+ is already on ClawHub \(read-back: stage published\); skipping/);
  assert.match(r.text, /==> plugin \S+ is already on ClawHub \(read-back: state published\); skipping/);
  const readBack = r.calls.find((c) => c.id === "clawhub package publication").args;
  assert.deepEqual(readBack.slice(2), [PLUGIN, "--version", VERSION, "--json"]);
});

test("clawhub publish: a read-back for another package or version never skips (plugin)", () => {
  for (const readBack of [[packageState("published", {}, "0.17.0")], [packageState("published", {}, VERSION, "@other/plugin")]]) {
    const r = publishClawhub(fixture(), {
      "clawhub skill publish": skillPublished,
      "clawhub package publish": fails("Error: Version already exists"),
      "clawhub package publication": readBack,
    });
    assert.equal(r.status, 1, r.text);
    assert.doesNotMatch(r.text, /skipping/);
  }
});

test("clawhub publish: a network timeout fails", () => {
  const r = publishClawhub(fixture(), {
    "clawhub skill publish": fails("Error: Publish (files 3/3): network timeout (ETIMEDOUT)"),
    "clawhub skill publication": fails("Error: network timeout (ETIMEDOUT)"),
  });
  assert.equal(r.status, 1, r.text);
  assert.doesNotMatch(r.text, /skipping|still pending/);
  assert.ok(!saysPublished(r.text, "skill"));
  assert.match(r.text, /==> skill \S+ is UNCONFIRMED: .* \(read-back: read-back command failed\)/);
  assert.doesNotMatch(r.text, /==> skill .* publish failed/);
  assert.equal(r.ids.filter((id) => id === "clawhub skill publication").length, 3, "bounded: 3 read-backs");
  assert.ok(!r.ids.includes("clawhub package publish"));
});

// ------------------------------------------------- F4: npm probe and retry

const NPM_ENV = { PROBE_RETRY_DELAY_SECONDS: "0" };
const e404 = { exit: 1, stdout: json({ error: { code: "E404", summary: `No match found for version ${VERSION}` } }), stderr: "npm error code E404\n" };
const transport = { exit: 1, stdout: json({ error: { code: "ETIMEDOUT", summary: "request to https://registry.npmjs.org failed" } }), stderr: "npm error code ETIMEDOUT\n" };
const found = (value) => ({ exit: 0, stdout: `${JSON.stringify(value)}\n` });
const fixtureIntegrity = (fx) => `sha512-${createHash("sha512").update(readFileSync(join(fx.work, "pkg.tgz"))).digest("base64")}`;

test("npm probe: found means skip", () => {
  const r = runHelper(fixture(), NPM_HELPER, ["probe"], { "npm view version": [found(VERSION)] }, NPM_ENV);
  assert.equal(r.status, 0, r.text);
  assert.equal(r.output, "skip=true\n");
});

test("npm probe: a clean E404 means publish", () => {
  const r = runHelper(fixture(), NPM_HELPER, ["probe"], { "npm view version": [e404] }, NPM_ENV);
  assert.equal(r.status, 0, r.text);
  assert.equal(r.output, "skip=false\n");
  assert.equal(r.calls.length, 1, "a clean not-found is not retried");
  assert.deepEqual(r.calls[0].args, ["view", `${NPM_NAME}@${VERSION}`, "version", "--json"]);
});

test("npm probe: a transport error does not become 'absent'", () => {
  for (const answer of [transport, { exit: 1, stderr: "npm error network socket hang up\n" }, { exit: 0, stdout: "" }, { exit: 0, stdout: "<html>502 Bad Gateway</html>" }]) {
    const r = runHelper(fixture(), NPM_HELPER, ["probe"], { "npm view version": [answer] }, NPM_ENV);
    assert.equal(r.status, 1, r.text);
    assert.equal(r.output, "", "no skip output: the job stops before the build");
    assert.equal(r.calls.length, 3, "bounded retry: 3 tries");
    assert.match(r.text, /Not treating that as absent/);
  }
});

test("npm probe: a transient error is retried and then answers", () => {
  const present = runHelper(fixture(), NPM_HELPER, ["probe"], { "npm view version": [transport, found(VERSION)] }, NPM_ENV);
  assert.equal(present.status, 0, present.text);
  assert.equal(present.output, "skip=true\n");
  const absent = runHelper(fixture(), NPM_HELPER, ["probe"], { "npm view version": [transport, transport, e404] }, NPM_ENV);
  assert.equal(absent.status, 0, absent.text);
  assert.equal(absent.output, "skip=false\n");
});

test("npm publish: success is green and publishes exactly the given tarball", () => {
  const r = runHelper(fixture(), NPM_HELPER, ["publish", "pkg.tgz"], { "npm publish": [{ exit: 0 }] }, NPM_ENV);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(r.calls.map((c) => c.args), [["publish", "pkg.tgz", "--access", "public"]]);
});

test("npm publish: a duplicate on publish with matching integrity goes green", () => {
  const fx = fixture();
  const r = runHelper(fx, NPM_HELPER, ["publish", "pkg.tgz"], {
    "npm publish": [{ exit: 1, stderr: "npm error code E403\nnpm error 403 You cannot publish over the previously published versions\n" }],
    "npm view dist.integrity": [found(fixtureIntegrity(fx))],
  }, NPM_ENV);
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /already published, same artifact/);
});

test("npm publish: a duplicate on publish with differing integrity goes red", () => {
  const r = runHelper(fixture(), NPM_HELPER, ["publish", "pkg.tgz"], {
    "npm publish": [{ exit: 1, stderr: "npm error code E403\nnpm error 403 You cannot publish over the previously published versions\n" }],
    "npm view dist.integrity": [found("sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==")],
  }, NPM_ENV);
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, /DIFFERENT artifact/);
  assert.doesNotMatch(r.text, /same artifact/);
});

test("npm publish: a failed publish with the version absent, or the registry unreadable, goes red and says which", () => {
  const absent = runHelper(fixture(), NPM_HELPER, ["publish", "pkg.tgz"], { "npm publish": [{ exit: 1, stderr: "npm error code E500\n" }], "npm view dist.integrity": [e404] }, NPM_ENV);
  assert.equal(absent.status, 1, absent.text);
  assert.match(absent.text, /ABSENT from npm/);
  const unreadable = runHelper(fixture(), NPM_HELPER, ["publish", "pkg.tgz"], { "npm publish": [{ exit: 1, stderr: "npm error code E500\n" }], "npm view dist.integrity": [transport] }, NPM_ENV);
  assert.equal(unreadable.status, 1, unreadable.text);
  assert.match(unreadable.text, /could not be read back/);
});

// --------------------------------------- the workflows run these helpers

const workflow = (name) => readFileSync(join(repoRoot, ".github", "workflows", name), "utf8");
/** Workflow text without YAML comments, so prose cannot satisfy or trip a check. */
const code = (name) => workflow(name).split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

test("clawhub-publish.yml: builds the tag it names, with the helper from the workflow's own commit", () => {
  const y = code("clawhub-publish.yml");
  assert.match(y, /version:\n\s+description: .*\n\s+required: true/);
  assert.match(y, /ref: \$\{\{ github\.workflow_sha \}\}/);
  assert.match(y, /ref: refs\/tags\/\$\{\{ steps\.tag\.outputs\.tag \}\}/);
  assert.equal((y.match(/persist-credentials: false/g) ?? []).length, 2, "both checkouts drop credentials");
  assert.match(y, /node "\$PUBLISH_TOOLS\/clawhub-publish\.mjs" resolve-tag/);
  assert.match(y, /node "\$PUBLISH_TOOLS\/clawhub-publish\.mjs" verify-versions/);
  assert.match(y, /node "\$PUBLISH_TOOLS\/clawhub-publish\.mjs" publish/);
  assert.match(y, /SOURCE_COMMIT=\$\(git rev-parse HEAD\)/);
  assert.match(y, /npm i -g clawhub@0\.27\.0\n/);
  assert.match(y, /timeout-minutes: \d+/);
  for (const gone of ["git describe", "GITHUB_SHA", "sed -i", "already exists", "writeFileSync", "clawhub --no-input"]) {
    assert.ok(!y.includes(gone), `${gone} must not be in clawhub-publish.yml`);
  }
  assert.ok(y.indexOf("github.workflow_sha") < y.indexOf("refs/tags/"), "helper is taken before the tag is checked out");
  assert.doesNotMatch(y, /node (\.\/)?scripts\/ci\/(clawhub|npm)-publish/, "the helper is never run from the tag checkout");
});

test("npm-publish.yml: probe and publish go through the helper from the workflow's own commit", () => {
  const y = code("npm-publish.yml");
  assert.match(y, /ref: \$\{\{ github\.workflow_sha \}\}/);
  assert.match(y, /ref: refs\/tags\/\$\{\{ steps\.tag\.outputs\.tag \}\}/);
  assert.equal((y.match(/persist-credentials: false/g) ?? []).length, 2);
  assert.match(y, /node "\$PUBLISH_TOOLS\/npm-publish\.mjs" resolve-tag/);
  assert.match(y, /node "\$PUBLISH_TOOLS\/npm-publish\.mjs" probe/);
  assert.match(y, /node "\$PUBLISH_TOOLS\/npm-publish\.mjs" publish "\$TGZ"/);
  assert.doesNotMatch(y, /npm (publish|view) /, "no inline npm publish or npm view");
  assert.ok(y.indexOf("github.workflow_sha") < y.indexOf("refs/tags/"));
  assert.doesNotMatch(y, /node (\.\/)?scripts\/ci\/(clawhub|npm)-publish/);
  assert.doesNotMatch(y, /\n\s+environment:/, "npm's trusted publisher names this workflow with no environment");
});

test("ci.yml runs these tests", () => {
  assert.match(code("ci.yml"), /node --test scripts\/ci\/publish-workflows\.contract\.mjs/);
});
