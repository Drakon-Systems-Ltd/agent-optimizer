// ClawHub publish logic for .github/workflows/clawhub-publish.yml. The workflow
// runs this file from its own commit (see publish-common.mjs); the tests in
// publish-workflows.contract.mjs drive this same file against a stub `clawhub`.
// It is a command, not a module: it always runs main().
//
//   node clawhub-publish.mjs resolve-tag       RELEASE_TAG / INPUT_VERSION -> tag, version
//   node clawhub-publish.mjs verify-versions   the three manifests must equal VERSION
//   node clawhub-publish.mjs publish           skill, then plugin
//
// Rules (clawhub CLI pinned to 0.27.0, whose behaviour was read):
//   * "published" is printed only when the registry reports that exact version
//     as published: in the publish response, or in a publication read-back.
//   * A version still in security checks is "pending": exit 2, never "published".
//   * A failing publish is skipped only when a read-back shows this exact
//     slug/package at this exact version as published. Error text never
//     produces a skip. The read-back carries no content hash, so the skip
//     proves name and version, not that the registry copy equals this tag.
//   * A pending skill does not hold the plugin back: the plugin is still
//     submitted and the run ends pending. A failed skill stops the run.
//   * Once the registry has said "pending" (in the publish response or in a
//     read-back), a later read-back that cannot be read does not turn that
//     into "failed": the run ends pending. Only a registry answer (published,
//     failed, absent) changes a known pending state.
//   * A failing publish whose read-back cannot be read is "UNCONFIRMED": red,
//     and worded apart from a publish the registry reports as failed or absent.
//     The publish command's error text is never read, for any outcome.
//   * The wait is a budget: no read-back retry starts after it is spent, and a
//     retry's own timeout is cut to what is left of it.
//
// Exit codes: 0 published or confirmed already published, 1 failed or refused,
// 2 pending.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Refusal, envInt, main, parseJson, resolveTagCommand, run, sleep } from "./publish-common.mjs";

const EXIT_FAILED = 1;
const EXIT_PENDING = 2;

// Skill publication stages in clawhub 0.27.0 (schema/schemaShared.js):
// pending_checks, checks_failed, checks_incomplete, ready_to_finalize,
// finalizing, failed, blocked, expired, unavailable, published.
const SKILL_PENDING_STAGES = new Set(["pending_checks", "ready_to_finalize", "finalizing"]);

function need(env, name) {
  const v = env[name];
  if (v === undefined || v === "") throw new Refusal(`Refusing: ${name} is not set.`);
  return v;
}

// ---------------------------------------------------------------- versions

/**
 * metadata.version from SKILL.md front matter. Read as text, with no YAML
 * parser (zero dependencies), so the accepted shape is narrow on purpose and
 * anything else is refused:
 *   - the file's first line is "---" and a later line "---" closes the block;
 *   - exactly one top-level "metadata:" key, written as a block mapping;
 *   - exactly one "  version: <value>" line (two spaces) inside that mapping.
 * A version line under any other key, or at the top level, does not count.
 */
function skillMetadataVersion(skillMd) {
  const lines = skillMd.split(/\r?\n/);
  if (lines[0] !== "---") throw new Refusal("Refusing: SKILL.md has no front matter on its first line.");
  const end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
  if (end === -1) throw new Refusal("Refusing: SKILL.md front matter is not closed.");
  const fm = lines.slice(1, end);

  const starts = fm.flatMap((l, i) => (/^metadata\s*:/.test(l) ? [i] : []));
  if (starts.length !== 1) throw new Refusal(`Refusing: expected one top-level metadata key in SKILL.md front matter, found ${starts.length}.`);
  if (!/^metadata:\s*(#.*)?$/.test(fm[starts[0]])) throw new Refusal("Refusing: SKILL.md metadata is not a block mapping.");

  // The mapping runs until the next line that starts in column 0 (blank lines
  // and comment lines aside).
  const block = [];
  for (const l of fm.slice(starts[0] + 1)) {
    if (/^\s*(#.*)?$/.test(l)) continue;
    if (/^\S/.test(l)) break;
    block.push(l);
  }
  const hits = block.filter((l) => /^ {2}version\s*:/.test(l));
  if (hits.length !== 1) throw new Refusal(`Refusing: expected one metadata.version line in SKILL.md, found ${hits.length}.`);
  const value = hits[0].replace(/^ {2}version\s*:\s*/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
  if (value === "") throw new Refusal("Refusing: SKILL.md metadata.version is empty.");
  return value;
}

/**
 * The tag is published as it is: nothing is rewritten. Each manifest must
 * already carry the version being published.
 */
function verifyVersions({ version, skillPath, pluginPath }) {
  const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
  const found = [
    [join(skillPath, "SKILL.md"), skillMetadataVersion(readFileSync(join(skillPath, "SKILL.md"), "utf8"))],
    [join(pluginPath, "package.json"), readJson(join(pluginPath, "package.json")).version],
    [join(pluginPath, "openclaw.plugin.json"), readJson(join(pluginPath, "openclaw.plugin.json")).version],
  ];
  const bad = found.filter(([, v]) => v !== version);
  for (const [file, v] of found) console.log(`${file}: ${v}`);
  if (bad.length > 0) {
    throw new Refusal(
      `Refusing: version mismatch, publishing ${version} but ` +
        bad.map(([file, v]) => `${file} says ${JSON.stringify(v)}`).join("; ") +
        ". Nothing was published.",
    );
  }
}

// --------------------------------------------------------------- read-back

const clawhub = (args, opts) => run("clawhub", ["--no-input", ...args], opts);

// Longest one read-back may take, and how many times a read-back that could
// not be read is tried after a FAILED publish command.
const READBACK_TIMEOUT_MS = 60_000;
const READBACK_TRIES = 3;

/**
 * Registry state of one exact skill version.
 * `clawhub skill publication` -> { skill: { slug }, publication: { version, stage } }
 */
function readBackSkill({ slug, version }, timeoutMs = READBACK_TIMEOUT_MS) {
  const r = clawhub(["skill", "publication", slug, "--version", version, "--json"], { timeoutMs });
  if (r.status !== 0) return { state: "unknown", detail: "read-back command failed" };
  const j = parseJson(r.stdout);
  const stage = j?.publication?.stage;
  if (j?.skill?.slug !== slug || j?.publication?.version !== version || typeof stage !== "string") {
    return { state: "unknown", detail: "read-back did not name this slug and version" };
  }
  if (stage === "published") return { state: "published", detail: `stage ${stage}` };
  if (SKILL_PENDING_STAGES.has(stage)) return { state: "pending", detail: `stage ${stage}` };
  // "retrying": the registry is waiting for another check attempt on this same
  // upload, so a checks_* stage is not final yet.
  if (j.publication.retrying === true) return { state: "pending", detail: `stage ${stage}, retrying` };
  if (stage === "unavailable") return { state: "unknown", detail: `stage ${stage}` };
  return { state: "failed", detail: `stage ${stage}` };
}

/**
 * Registry state of one exact package version.
 * `clawhub package publication` -> { name, version, state, stage? }
 */
function readBackPackage({ name, version }, timeoutMs = READBACK_TIMEOUT_MS) {
  const r = clawhub(["package", "publication", name, "--version", version, "--json"], { timeoutMs });
  if (r.status !== 0) return { state: "unknown", detail: "read-back command failed" };
  const j = parseJson(r.stdout);
  if (j?.name !== name || j?.version !== version || typeof j?.state !== "string") {
    return { state: "unknown", detail: "read-back did not name this package and version" };
  }
  if (j.state === "published") return { state: "published", detail: "state published" };
  if (j.state === "pending") return { state: "pending", detail: `state pending${j.stage ? ` (${j.stage})` : ""}` };
  return { state: j.state === "absent" ? "absent" : "failed", detail: `state ${j.state}` };
}

// ----------------------------------------------------------------- publish

/**
 * Publish one artifact and decide the outcome. Returns an exit code.
 *   label     "skill drakon-agent-optimizer@0.17.1", for the log
 *   args      clawhub arguments (with --json)
 *   timeoutMs bound on the publish command itself
 *   readBack  (timeoutMs) => { state, detail }
 *   waitSeconds / pollSeconds  budget for waiting on a pending version
 *   cliWaits  true when the publish command already waits (--wait): the budget
 *             then runs from the start of that command, not from its return
 *
 * Only registry answers decide. `state` is one of published, pending, failed,
 * absent, unknown; "unknown" means the read-back could not be read (command
 * failed, timed out, or did not name this artifact). It is never taken as
 * published, and never cancels an earlier "pending".
 */
function publishOne({ label, args, timeoutMs, readBack, waitSeconds, pollSeconds, cliWaits = false }) {
  console.log(`--- ${label}: publishing`);
  const startedAt = Date.now();
  const r = clawhub(args, { timeoutMs });
  const rerun = "It is NOT confirmed public; re-run this workflow once ClawHub's checks finish.";

  if (r.status === 0) {
    const j = parseJson(r.stdout);
    if (j?.publicationStatus === "published") {
      console.log(`==> ${label} published.`);
      return 0;
    }
    // Accepted but not reported as published: wait for the registry to say so.
    // The CLI's own JSON answer "pending" is a registry state, and is kept.
    let knownPending = j?.publicationStatus === "pending";
    const deadline = (cliWaits ? startedAt : Date.now()) + waitSeconds * 1000;
    console.log(`${label}: submitted, publication status ${JSON.stringify(j?.publicationStatus ?? "not reported")}; waiting up to ${Math.max(0, Math.ceil((deadline - Date.now()) / 1000))}s.`);
    let last;
    for (;;) {
      // The first read-back always runs, with the full read-back timeout: one
      // observation is needed to decide at all. A retry starts only while
      // budget is left, and may not outlive it. A retry that the deadline cut
      // off is not an observation: the one before it stands.
      const left = deadline - Date.now();
      if (last !== undefined && left <= 0) break;
      const seen = readBack(last === undefined ? READBACK_TIMEOUT_MS : Math.min(READBACK_TIMEOUT_MS, left));
      if (seen.state === "unknown" && last !== undefined && Date.now() >= deadline) break;
      last = seen;
      if (last.state === "published") {
        console.log(`==> ${label} published (read-back: ${last.detail}).`);
        return 0;
      }
      if (last.state === "failed" || last.state === "absent") {
        console.error(`==> ${label} was not published (read-back: ${last.detail}).`);
        return EXIT_FAILED;
      }
      if (last.state === "pending") knownPending = true;
      const rest = deadline - Date.now();
      if (rest <= 0) break;
      sleep(Math.min(pollSeconds * 1000, rest));
    }
    if (last.state === "pending") {
      console.error(`==> ${label} is still pending after ${waitSeconds}s (read-back: ${last.detail}). ${rerun}`);
      return EXIT_PENDING;
    }
    if (knownPending) {
      console.error(`==> ${label} was last confirmed pending, and the registry could not be read after that (read-back: ${last.detail}). Treated as pending, not as failed. ${rerun}`);
      return EXIT_PENDING;
    }
    console.error(`==> ${label} could not be confirmed as published within ${waitSeconds}s (read-back: ${last.detail}).`);
    return EXIT_FAILED;
  }

  // The publish command failed. Only the registry can turn that into a skip or
  // into "pending"; the command's own error text is not read. A read-back that
  // cannot be read is tried again a bounded number of times.
  console.log(`${label}: publish command exited ${r.status}; reading the registry back.`);
  let rb;
  for (let attempt = 1; ; attempt++) {
    rb = readBack(READBACK_TIMEOUT_MS);
    if (rb.state !== "unknown" || attempt >= READBACK_TRIES) break;
    console.log(`${label}: read-back ${attempt}/${READBACK_TRIES} could not be read (${rb.detail}); trying again.`);
    sleep(pollSeconds * 1000);
  }
  if (rb.state === "published") {
    console.log(`==> ${label} is already on ClawHub (read-back: ${rb.detail}); skipping.`);
    return 0;
  }
  if (rb.state === "pending") {
    console.error(`==> ${label} is still pending (read-back: ${rb.detail}). ${rerun}`);
    return EXIT_PENDING;
  }
  if (rb.state === "unknown") {
    console.error(`==> ${label} is UNCONFIRMED: the publish command failed and the registry could not be read back in ${READBACK_TRIES} tries (read-back: ${rb.detail}). It may or may not have been submitted. Not counted as published or as pending; check ClawHub before re-running.`);
    return EXIT_FAILED;
  }
  console.error(`==> ${label} publish failed (read-back: ${rb.detail}).`);
  return EXIT_FAILED;
}

function publishAll(env = process.env) {
  // Every setting is read before the first clawhub call, so a missing one
  // cannot leave the skill published and the plugin not.
  const version = need(env, "VERSION");
  const skillPath = need(env, "SKILL_PATH");
  const skillSlug = need(env, "SKILL_SLUG");
  const skillName = need(env, "SKILL_NAME");
  const pluginPath = need(env, "PLUGIN_PATH");
  const pluginOwner = need(env, "PLUGIN_OWNER");
  const pluginDisplayName = need(env, "PLUGIN_DISPLAY_NAME");
  const pluginTopics = need(env, "PLUGIN_TOPICS");
  const sourceRepo = need(env, "GITHUB_REPOSITORY");
  const sourceCommit = need(env, "SOURCE_COMMIT");
  if (!/^[0-9a-f]{40}$/.test(sourceCommit)) throw new Refusal("Refusing: SOURCE_COMMIT is not a full commit SHA.");
  const waitSeconds = envInt("WAIT_TIMEOUT_SECONDS", 600, env);
  const pollSeconds = envInt("POLL_SECONDS", 15, env);
  if (waitSeconds < 1) throw new Refusal("Refusing: WAIT_TIMEOUT_SECONDS must be at least 1.");
  const changelog = env.CHANGELOG || `Release v${version}: see CHANGELOG.md in the source repo.`;

  verifyVersions({ version, skillPath, pluginPath });
  const pluginName = JSON.parse(readFileSync(join(pluginPath, "package.json"), "utf8")).name;
  if (typeof pluginName !== "string" || pluginName === "") throw new Refusal("Refusing: plugin package.json has no name.");

  const skill = publishOne({
    label: `skill ${skillSlug}@${version}`,
    args: [
      "skill", "publish", skillPath,
      "--slug", skillSlug,
      "--name", skillName,
      "--version", version,
      "--changelog", changelog,
      "--source-repo", sourceRepo,
      "--source-commit", sourceCommit,
      "--source-path", skillPath,
      "--json",
    ],
    timeoutMs: 300_000,
    readBack: (ms) => readBackSkill({ slug: skillSlug, version }, ms),
    waitSeconds,
    pollSeconds,
  });
  if (skill !== 0 && skill !== EXIT_PENDING) return skill;
  if (skill === EXIT_PENDING) console.log("The skill is pending; the plugin is still submitted, and this run will end pending.");

  const plugin = publishOne({
    label: `plugin ${pluginName}@${version}`,
    args: [
      "package", "publish", pluginPath,
      "--owner", pluginOwner,
      "--display-name", pluginDisplayName,
      "--version", version,
      "--changelog", changelog,
      "--topics", pluginTopics,
      "--wait",
      "--wait-timeout", String(waitSeconds),
      "--json",
    ],
    // The CLI enforces --wait-timeout itself; this only bounds a hung process.
    timeoutMs: (waitSeconds + 300) * 1000,
    readBack: (ms) => readBackPackage({ name: pluginName, version }, ms),
    waitSeconds,
    pollSeconds,
    cliWaits: true,
  });
  if (plugin !== 0 && plugin !== EXIT_PENDING) return plugin;
  if (skill === EXIT_PENDING || plugin === EXIT_PENDING) {
    const which = [skill === EXIT_PENDING && "skill", plugin === EXIT_PENDING && "plugin"].filter(Boolean).join(" and ");
    console.error(`ClawHub publish for ${version} is NOT complete: ${which} still pending. Re-run this workflow once ClawHub's checks finish.`);
    return EXIT_PENDING;
  }

  console.log(`ClawHub publish complete for ${version}: skill and plugin are published.`);
  return 0;
}

main({
  "resolve-tag": () => resolveTagCommand(),
  "verify-versions": () =>
    verifyVersions({
      version: need(process.env, "VERSION"),
      skillPath: need(process.env, "SKILL_PATH"),
      pluginPath: need(process.env, "PLUGIN_PATH"),
    }),
  publish: () => publishAll(),
});
