// Shared by clawhub-publish.mjs and npm-publish.mjs, the helpers the two publish
// workflows run. The workflows copy scripts/ci/*.mjs from the workflow's own
// commit (github.workflow_sha) to the runner temp dir BEFORE the release tag is
// checked out, so the tag's content can never replace this logic and a dispatch
// for an older tag still gets the current logic.
//
// Zero dependencies: node built-ins only.

import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

// Tag policy: v<SemVer 2.0.0 version>, with an optional pre-release and NO build
// metadata. Numeric parts have no leading zeros and pre-release identifiers are
// never empty, as SemVer requires. Build metadata (v1.2.3+build) is valid
// SemVer but is refused on purpose: the tag, the manifests and the registry
// version must be the same string, and these workflows have never published a
// "+build" version. JS `$` without the m flag only matches at the very end of
// the input, so a multi-line value cannot pass.
const NUM = "(?:0|[1-9][0-9]*)";
const PRE_ID = "(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)";
const TAG_RE = new RegExp(`^v${NUM}\\.${NUM}\\.${NUM}(?:-${PRE_ID}(?:\\.${PRE_ID})*)?$`);
const TAG_WITH_BUILD_RE = /^v[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.-]*\+[0-9A-Za-z.+-]*$/;

export class Refusal extends Error {}

/**
 * Release tag if the run is a release event, else v<input>. There is no
 * fallback: a dispatch without a version is refused.
 */
export function resolveTag({ releaseTag = "", inputVersion = "" }) {
  let tag;
  if (releaseTag !== "") {
    tag = releaseTag;
  } else if (inputVersion !== "") {
    tag = `v${inputVersion.replace(/^v/, "")}`;
  } else {
    throw new Refusal("Refusing: no release tag and no version input.");
  }
  if (!TAG_RE.test(tag)) {
    if (TAG_WITH_BUILD_RE.test(tag)) {
      throw new Refusal(`Refusing: ${JSON.stringify(tag)} carries build metadata ("+..."). Release tags here are v<major>.<minor>.<patch>[-prerelease] only.`);
    }
    throw new Refusal(`Refusing: ${JSON.stringify(tag)} is not a v<semver> tag (v<major>.<minor>.<patch>[-prerelease], no leading zeros, no empty pre-release part).`);
  }
  return { tag, version: tag.slice(1) };
}

/** `resolve-tag` subcommand body: validate, print, and export step outputs. */
export function resolveTagCommand(env = process.env) {
  const { tag, version } = resolveTag({
    releaseTag: env.RELEASE_TAG ?? "",
    inputVersion: env.INPUT_VERSION ?? "",
  });
  console.log(`tag=${tag}`);
  console.log(`version=${version}`);
  setOutput("tag", tag, env);
  setOutput("version", version, env);
}

export function setOutput(name, value, env = process.env) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

/**
 * Run a command, capture its output and echo it to the job log. A spawn error
 * or a timeout comes back as a non-zero status, never as success.
 */
export function run(cmd, args, { timeoutMs = 120_000, echo = true } = {}) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: Math.max(1, Math.ceil(timeoutMs)),
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  if (echo) {
    if (stdout) process.stdout.write(stdout.endsWith("\n") ? stdout : `${stdout}\n`);
    if (stderr) process.stderr.write(stderr.endsWith("\n") ? stderr : `${stderr}\n`);
  }
  let status = r.status;
  if (r.error || status === null) {
    const why = r.error ? r.error.message : `killed by ${r.signal}`;
    process.stderr.write(`${cmd}: did not complete (${why})\n`);
    status = 1;
  }
  return { status, stdout, stderr };
}

/**
 * On a `release` run the workflow checks the release tag out by name, a second
 * lookup made after the event fired. This binds that checkout to the event: the
 * checked-out commit must be GITHUB_SHA, the commit the release event named
 * (both variables are runner defaults). A tag moved in between is refused. A
 * dispatch run names a tag itself and has no event commit, so it is not bound.
 *
 * `sourceCommit`, when given, is a commit the caller is about to report as the
 * source; it must be the event's commit as well.
 */
export function assertReleaseCommit(env = process.env, sourceCommit) {
  if (env.GITHUB_EVENT_NAME !== "release") return;
  const eventSha = env.GITHUB_SHA ?? "";
  if (!/^[0-9a-f]{40}$/.test(eventSha)) {
    throw new Refusal("Refusing: this is a release run but GITHUB_SHA is not set to a full commit SHA, so the checkout cannot be tied to the release event. Nothing was published.");
  }
  const r = run("git", ["rev-parse", "HEAD"], { timeoutMs: 30_000 });
  const head = r.status === 0 ? r.stdout.trim() : "";
  if (!/^[0-9a-f]{40}$/.test(head)) {
    throw new Refusal("Refusing: this is a release run and the checked-out commit could not be read (git rev-parse HEAD). Nothing was published.");
  }
  if (head !== eventSha) {
    throw new Refusal(`Refusing: the checked-out commit is ${head}, but the release event is for commit ${eventSha}. The tag does not point at the commit this release run was started for. Nothing was published.`);
  }
  if (sourceCommit !== undefined && sourceCommit !== eventSha) {
    throw new Refusal(`Refusing: SOURCE_COMMIT is ${sourceCommit}, but the release event is for commit ${eventSha} (which is what is checked out). Nothing was published.`);
  }
  console.log(`release run: checked-out commit ${head} is the release event's commit.`);
}

/** The JSON document in `text`, or undefined. Tolerates log lines around it. */
export function parseJson(text) {
  const t = (text ?? "").trim();
  if (t === "") return undefined;
  try {
    return JSON.parse(t);
  } catch {
    // fall through: look for one object between the first "{" and the last "}"
  }
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a === -1 || b <= a) return undefined;
  try {
    return JSON.parse(t.slice(a, b + 1));
  } catch {
    return undefined;
  }
}

export function sleep(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** A non-negative integer from the environment, or the default. */
export function envInt(name, fallback, env = process.env) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Refusal(`Refusing: ${name}=${JSON.stringify(raw)} is not a non-negative integer.`);
  return n;
}

/** Run a subcommand table; a Refusal exits 1 with its message, no stack. */
export function main(commands, argv = process.argv.slice(2)) {
  const [name, ...rest] = argv;
  const fn = commands[name];
  if (!fn) {
    console.error(`usage: <${Object.keys(commands).join("|")}>`);
    process.exit(64);
  }
  try {
    const code = fn(rest);
    process.exit(typeof code === "number" ? code : 0);
  } catch (e) {
    if (e instanceof Refusal) {
      console.error(e.message);
      process.exit(1);
    }
    throw e;
  }
}
