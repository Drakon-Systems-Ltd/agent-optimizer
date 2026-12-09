// ClawHub publish logic for .github/workflows/clawhub-publish.yml. The workflow
// runs this file from its own commit (see publish-common.mjs); the tests in
// publish-workflows.contract.mjs drive this same file against a stub `clawhub`.
// It is a command, not a module: it always runs main().
//
//   node clawhub-publish.mjs resolve-tag       RELEASE_TAG / INPUT_VERSION -> tag, version
//   node clawhub-publish.mjs verify-versions   the three manifests must equal VERSION;
//                                              on a release run the checkout must be the event's commit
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
//   * The publish command's own answer counts only when it carries the
//     requested slug (skill) or name (plugin) and the requested version. In
//     0.27.0 those fields are the CLI's statement of what it submitted (its
//     --slug/--version, or the name and version it resolved from the plugin
//     folder), next to the registry's publication status for that request.
//     They are not the registry's own naming of the artifact: only a
//     read-back gives that. An answer without them decides nothing.
//   * A pending skill does not hold the plugin back: the plugin is still
//     submitted. The run then ends pending unless the plugin fails, which is
//     red (1). A failed skill stops the run.
//   * Once the registry has said "pending" (in the publish response or in a
//     read-back), a later read-back that cannot be read does not turn that
//     into "failed": the run ends pending. Only a registry answer (published,
//     failed, absent) changes a known pending state.
//   * A failing publish whose read-back gives no readable answer is
//     "UNCONFIRMED": red, and worded apart from a publish the registry reports
//     as failed or absent. (For a skill, 0.27.0's read-back cannot say "absent":
//     a version that is not there and a registry that cannot be reached both
//     make the read-back command fail, so both end here.) The publish
//     command's error text is never read, for any outcome.
//   * The wait is a budget: no read-back retry starts with less than a few
//     seconds of it left, and a retry's own timeout is cut to what is left.
//   * On a release run, verify-versions and publish both refuse unless the
//     checked-out commit is GITHUB_SHA, the commit the release event named: a
//     tag moved after the event is not built and not published. Dispatch runs
//     look the tag up themselves and are not bound.
//
// Exit codes: 0 published or confirmed already published, 1 failed or refused,
// 2 pending.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Refusal, assertReleaseCommit, envInt, main, parseJson, resolveTagCommand, run, sleep } from "./publish-common.mjs";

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
 *   - exactly one top-level "metadata:" key, unquoted, written as a block
 *     mapping whose children are indented two spaces;
 *   - exactly one "  version: <value>" line (two spaces) inside that mapping,
 *     its value one plain or quoted word, with an optional trailing comment;
 *   - nothing a YAML reader could join to, or read in place of, that line:
 *     every direct child of metadata is a plain unquoted key ("author:"), the
 *     line after the version line is not indented deeper (a continuation of
 *     its value), and no quoted or flow value anywhere in the front matter
 *     runs past its own line (see refuseMultiLineValues).
 * A version line under any other key, or at the top level, does not count.
 */
// C0 controls other than tab (a lone CR among them), DEL, NEL, and every
// non-ASCII character JS \s or YAML counts as a space or a line break.
const UNREADABLE_CHAR_RE = /[\u0000-\u0008\u000A-\u001F\u007F\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/;

function skillMetadataVersion(skillMd) {
  const lines = skillMd.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (!/^---\s*$/.test(lines[0])) throw new Refusal("Refusing: SKILL.md has no front matter on its first line.");
  const end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
  if (end === -1) throw new Refusal("Refusing: SKILL.md front matter is not closed.");
  const fm = lines.slice(1, end);

  // This reader splits lines on LF and CRLF and takes space and tab as the only
  // blanks. YAML readers also break lines on a lone CR, NEL, LS and PS, and
  // none of them takes NBSP and the like as blank, so a front matter holding
  // any such character is not read here at all.
  const odd = fm.find((l) => UNREADABLE_CHAR_RE.test(l));
  if (odd !== undefined) {
    throw new Refusal(`Refusing: SKILL.md front matter has a control character, a lone carriage return or a non-ASCII space or line break in the line ${JSON.stringify(odd.slice(0, 60))}.`);
  }

  // Another spelling of the same key would be a second metadata mapping to a
  // YAML reader, so it is refused instead of ignored.
  if (fm.some((l) => /^(["'])metadata\1\s*:/.test(l) || /^\?/.test(l))) {
    throw new Refusal("Refusing: SKILL.md front matter has a quoted or complex top-level key; write metadata as a plain key.");
  }
  // The front matter must be a mapping written as plain "key:" lines in column
  // 0. Anything else there (a root block scalar ">", a list, a stray value) is
  // a document in which "metadata:" need not be a key at all.
  const notKey = fm.find((l) => /^[^ \t#]/.test(l) && !isPlainKeyLine(l, 0));
  if (notKey !== undefined) throw new Refusal(`Refusing: SKILL.md front matter has a top-level line that is not a plain "key:" line: ${JSON.stringify(notKey.slice(0, 60))}.`);
  const starts = fm.flatMap((l, i) => (/^metadata\s*:/.test(l) ? [i] : []));
  if (starts.length !== 1) throw new Refusal(`Refusing: expected one top-level metadata key in SKILL.md front matter, found ${starts.length}.`);
  if (!/^metadata:\s*(#.*)?$/.test(fm[starts[0]])) throw new Refusal("Refusing: SKILL.md metadata is not a block mapping.");

  // The mapping runs until the next line that starts in column 0 (blank lines
  // and comment lines aside).
  const block = [];
  for (const l of fm.slice(starts[0] + 1)) {
    if (/^\s*(#.*)?$/.test(l)) continue;
    if (/^[^ \t]/.test(l)) break;
    block.push(l);
  }
  if (block.length > 0 && (!/^ {2}\S/.test(block[0]) || block.some((l) => !/^ {2}/.test(l)))) {
    throw new Refusal("Refusing: SKILL.md metadata children must be indented two spaces.");
  }
  // A quoted or complex child key ('"version":', "? version") is another
  // spelling a YAML reader accepts, and for a duplicate key the last one wins.
  if (block.some((l) => /^ {2}["'?]/.test(l))) {
    throw new Refusal("Refusing: SKILL.md metadata has a quoted or complex child key; write its keys as plain keys.");
  }
  refuseMultiLineValues(fm);
  const badChild = block.find((l) => /^ {2}\S/.test(l) && !isPlainKeyLine(l, 2));
  if (badChild !== undefined) throw new Refusal(`Refusing: SKILL.md metadata has a child line that is not a plain "key:" line: ${JSON.stringify(badChild.slice(0, 60))}.`);
  const hits = block.filter((l) => /^ {2}version\s*:/.test(l));
  if (hits.length !== 1) throw new Refusal(`Refusing: expected one metadata.version line in SKILL.md, found ${hits.length}.`);
  // A deeper-indented line straight after the version line continues its value
  // for a YAML reader ("1.0.0" + "beta" is "1.0.0 beta"). Blank and comment
  // lines are not in `block`, so they do not hide one.
  const next = block[block.indexOf(hits[0]) + 1];
  if (next !== undefined && /^ {3}/.test(next)) {
    throw new Refusal("Refusing: SKILL.md metadata.version is followed by a deeper-indented line, which continues its value; write the version on one line.");
  }
  const m = /^ {2}version\s*:[ \t]+(?:"([^"]+)"|'([^']+)'|([^\s#"'][^\s"']*))[ \t]*(?:#.*)?$/.exec(hits[0]);
  if (!m) throw new Refusal("Refusing: SKILL.md metadata.version is empty or is not one plain or quoted word.");
  return m[1] ?? m[2] ?? m[3];
}

/** True when `line` is a plain unquoted "key:" line at exactly `indent` spaces. */
function isPlainKeyLine(line, indent) {
  return new RegExp(`^ {${indent}}[A-Za-z0-9_][A-Za-z0-9_.-]*[ \\t]*:(?:[ \\t]|$)`).test(line);
}

/**
 * Refuse front matter in which a value could run on past its own line in a way
 * this line reader does not follow: a multi-line quoted or flow value can
 * contain a later "metadata:" or "  version:" line, which a YAML reader then
 * does not see as a key at all. Every quoted or flow value, at any depth, must
 * be one simple value that opens and closes on one line (no escapes, no
 * nesting: valid YAML beyond that is refused too, on purpose); anchors,
 * aliases, tags, quoted keys and complex keys are refused. Block scalars
 * ("key: >", "- |") are followed by indentation and their text is not
 * inspected; a header this reader does not recognise leaves the text to be
 * inspected as lines, which can only refuse more. Plain multi-line values need no rule here: YAML ends
 * them at the first line that is not indented deeper than their key.
 */
function refuseMultiLineValues(fm) {
  const refuse = (l, why) => {
    throw new Refusal(`Refusing: SKILL.md front matter has a line this reader cannot read (${why}): ${JSON.stringify(l.slice(0, 60))}.`);
  };
  let scalarParent = -1; // key column of the block scalar being skipped, or -1
  let scalarIndent = -1; // indent of that block scalar's first text line
  for (const l of fm) {
    if (/^\s*$/.test(l)) continue;
    const indent = /^ */.exec(l)[0].length; // a tab ends the count, so a tab-indented line is never skipped as block scalar text
    if (scalarParent >= 0) {
      if (indent > scalarParent) {
        if (scalarIndent === -1) scalarIndent = indent;
        if (indent < scalarIndent) refuse(l, "a block scalar line indented less than its first line");
        continue;
      }
      scalarParent = -1;
    }
    if (/^\s*#/.test(l)) continue;
    if (/^ *\t/.test(l)) refuse(l, "a tab in the indentation");
    const dashes = /^(?:-[ \t]+)*/.exec(l.slice(indent))[0];
    const keyColumn = indent + dashes.length;
    const body = l.slice(keyColumn).trimEnd();
    if (/^(?:\?|:)(?:[ \t]|$)/.test(body)) refuse(l, "a complex key");
    const opener = /^["'[{&!*]/.test(body) ? body : /:[ \t]+(["'[{&!*].*)$/.exec(body)?.[1];
    if (opener !== undefined) {
      const closed =
        /^"[^"\\]*"[ \t]*(?:#.*)?$/.test(opener) ||
        /^'[^']*'[ \t]*(?:#.*)?$/.test(opener) ||
        /^\[[^[\]{}"']*\][ \t]*(?:#.*)?$/.test(opener) ||
        /^\{[^[\]{}"']*\}[ \t]*(?:#.*)?$/.test(opener);
      if (!closed) refuse(l, "a quoted or flow value that is not one simple value closed on this line, or a quoted key, an anchor, an alias or a tag");
    }
    // "key: >" (the key may hold spaces): the text is indented deeper than the
    // key. "- >": deeper than the dash. A bare ">" on its own line: deeper
    // than the ">" is the most this reader can know, so that is what it skips.
    const header = /^([A-Za-z0-9_][A-Za-z0-9_. -]*:[ \t]+)?[|>][0-9+-]*(?:[ \t]+#.*)?$/.exec(body);
    if (header) {
      scalarParent = header[1] === undefined && dashes !== "" ? indent + dashes.lastIndexOf("-") : keyColumn;
      scalarIndent = -1;
    }
  }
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

// Longest one read-back may take. After a FAILED publish command, a read-back
// that gives no readable answer is tried up to READBACK_TRIES times, all inside
// one READBACK_TIMEOUT_MS, so that path costs no more than one read-back did.
// No retry is started with less than RETRY_FLOOR_MS of budget left: it could
// not finish, and would only leave a timeout line in the log. On the
// failed-publish path that is checked twice: before the poll sleep (the whole
// interval must fit above the floor) and again straight before the read.
const READBACK_TIMEOUT_MS = 60_000;
const READBACK_TRIES = 3;
const RETRY_FLOOR_MS = 5_000;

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
 *   namesThis (json) => true only when the publish command's own JSON answer
 *             names this artifact and this version, each an exact string
 *             match. An answer that does not (a field missing, of another
 *             type, or with another value) decides nothing: it is neither
 *             "published" nor "pending", nor a failure. The read-back decides.
 *   waitSeconds / pollSeconds  budget for waiting on a pending version
 *   cliWaits  true when the publish command already waits (--wait): the budget
 *             then runs from the start of that command (upload included), not
 *             from its return. In 0.27.0 `package publish --wait` exits 0 only
 *             once published, so an exit 0 that is not "published" is not
 *             expected from it; if it happens, it gets one read-back and
 *             whatever is left of the budget, never a second full wait.
 *
 * Only registry answers decide. `state` is one of published, pending, failed,
 * absent, unknown; "unknown" means the read-back could not be read (command
 * failed, timed out, or did not name this artifact). It is never taken as
 * published, and never cancels an earlier "pending".
 */
function publishOne({ label, args, timeoutMs, readBack, namesThis, waitSeconds, pollSeconds, cliWaits = false }) {
  console.log(`--- ${label}: publishing`);
  const startedAt = Date.now();
  const r = clawhub(args, { timeoutMs });
  const rerun = "It is NOT confirmed public; re-run this workflow once ClawHub's checks finish.";

  if (r.status === 0) {
    const j = parseJson(r.stdout);
    // The answer's status counts only when the answer is about this artifact
    // at this version. Otherwise it is logged and dropped, never read as a
    // success, a pending state or a failure, and the read-back below decides.
    const named = namesThis(j) === true;
    const status = named ? j.publicationStatus : undefined;
    if (status === "published") {
      console.log(`==> ${label} published.`);
      return 0;
    }
    // No JSON object at all is a different thing to read in a log than an
    // object about something else; neither is counted.
    const answered = j !== null && typeof j === "object";
    if (!named && answered) console.log(`${label}: the publish response did not name this artifact and version, so its status is not counted; reading the registry back.`);
    // Accepted but not reported as published: wait for the registry to say so.
    // The CLI's own JSON answer "pending" is a registry state, and is kept.
    let knownPending = status === "pending";
    const deadline = (cliWaits ? startedAt : Date.now()) + waitSeconds * 1000;
    console.log(`${label}: submitted, publication status ${JSON.stringify(named ? (status ?? "not reported") : answered ? "not counted" : "not reported")}; waiting up to ${Math.max(0, Math.ceil((deadline - Date.now()) / 1000))}s.`);
    let last;
    for (;;) {
      // The first read-back always runs, with the full read-back timeout: one
      // observation is needed to decide at all. A retry starts only while a
      // usable amount of budget is left, and may not outlive it. A retry that
      // the deadline cut off is not an observation: the one before it stands.
      const left = deadline - Date.now();
      if (last !== undefined && left < RETRY_FLOOR_MS) break;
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
  // into "pending"; the command's own error text is not read. A read-back with
  // no readable answer is tried again, inside one read-back's worth of time.
  console.log(`${label}: publish command exited ${r.status}; reading the registry back.`);
  const readBy = Date.now() + READBACK_TIMEOUT_MS;
  let rb;
  let tries = 0;
  for (;;) {
    // Checked immediately before every retry (not the first read, which always
    // runs): the time left is measured after the sleep, not before it.
    const left = readBy - Date.now();
    if (tries > 0 && left < RETRY_FLOOR_MS) break;
    rb = readBack(Math.max(1, left));
    tries++;
    if (rb.state !== "unknown" || tries >= READBACK_TRIES) break;
    // A retry comes one poll interval later. If that interval does not fit
    // above the floor, no retry is started: sleeping right up to the floor
    // would start it with the floor less whatever the timer overslept.
    const rest = readBy - Date.now();
    if (rest - pollSeconds * 1000 < RETRY_FLOOR_MS) break;
    console.log(`${label}: read-back ${tries} gave no readable answer (${rb.detail}); next try in ${pollSeconds}s.`);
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
    console.error(`==> ${label} is UNCONFIRMED: the publish command failed and the registry gave no readable answer for this version in ${tries} ${tries === 1 ? "try" : "tries"} (read-back: ${rb.detail}). Not counted as published or as pending. Either this version is not on ClawHub or the registry could not be read; check ClawHub before re-running.`);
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
  // Release runs only: the checkout, and the commit about to be reported as
  // the source, must be the release event's commit. Before any clawhub call.
  assertReleaseCommit(env, sourceCommit);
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
    namesThis: (j) => j?.slug === skillSlug && j?.version === version,
    waitSeconds,
    pollSeconds,
  });
  if (skill !== 0 && skill !== EXIT_PENDING) return skill;
  if (skill === EXIT_PENDING) console.log("The skill is pending; the plugin is still submitted.");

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
    namesThis: (j) => j?.name === pluginName && j?.version === version,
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
  "verify-versions": () => {
    // First thing after the tag checkout, before the CLI install and the build.
    assertReleaseCommit(process.env);
    verifyVersions({
      version: need(process.env, "VERSION"),
      skillPath: need(process.env, "SKILL_PATH"),
      pluginPath: need(process.env, "PLUGIN_PATH"),
    });
  },
  publish: () => publishAll(),
});
