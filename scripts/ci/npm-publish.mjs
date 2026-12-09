// npm publish logic for .github/workflows/npm-publish.yml. The workflow runs
// this file from its own commit (see publish-common.mjs); the tests in
// publish-workflows.contract.mjs drive this same file against a stub `npm`.
// It is a command, not a module: it always runs main().
//
//   node npm-publish.mjs resolve-tag      RELEASE_TAG / INPUT_VERSION -> tag, version
//   node npm-publish.mjs probe            is package.json's name@version on npm? -> skip=true|false
//   node npm-publish.mjs publish <tgz>    publish that tarball
//
// Probe outcomes are three, not two:
//   found            -> skip=true
//   clean not-found  -> skip=false (npm's structured E404)
//   anything else    -> retried (3 tries in all), then the job fails. A registry
//                       or network error is never read as "absent".
//
// If `npm publish` fails, the registry is probed once more. The run goes green
// only when this version is on npm with the same dist.integrity as the tarball
// that was packed here ("already published, same artifact"). A different
// integrity, an absent version or an unreadable registry is red, and says which.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { Refusal, envInt, main, parseJson, resolveTagCommand, run, setOutput, sleep } from "./publish-common.mjs";

const PROBE_TRIES = 3;

function packageId() {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  if (typeof pkg.name !== "string" || typeof pkg.version !== "string") throw new Refusal("Refusing: package.json has no name or version.");
  return { name: pkg.name, version: pkg.version };
}

/**
 * One `npm view <name>@<version> <field> --json`.
 *   { kind: "found", value }   exit 0 and a JSON string
 *   { kind: "absent" }         npm's E404 error document
 *   { kind: "error", detail }  everything else
 */
function viewOnce(spec, field) {
  const r = run("npm", ["view", spec, field, "--json"], { timeoutMs: 60_000 });
  const j = parseJson(r.stdout);
  if (r.status === 0) {
    if (typeof j === "string" && j !== "") return { kind: "found", value: j };
    return { kind: "error", detail: `npm view exited 0 without a ${field} string` };
  }
  if (j?.error?.code === "E404") return { kind: "absent" };
  return { kind: "error", detail: `npm view exited ${r.status}${j?.error?.code ? ` (${j.error.code})` : ""}` };
}

/** viewOnce with a bounded retry on "error" only. */
function view(spec, field, retryDelaySeconds) {
  let last;
  for (let attempt = 1; attempt <= PROBE_TRIES; attempt += 1) {
    last = viewOnce(spec, field);
    if (last.kind !== "error") return last;
    console.error(`npm probe ${attempt}/${PROBE_TRIES} for ${spec} failed: ${last.detail}`);
    if (attempt < PROBE_TRIES) sleep(retryDelaySeconds * 1000 * attempt);
  }
  return last;
}

function probe() {
  const { name, version } = packageId();
  const spec = `${name}@${version}`;
  const r = view(spec, "version", envInt("PROBE_RETRY_DELAY_SECONDS", 5));
  if (r.kind === "found") {
    if (r.value !== version) throw new Refusal(`Refusing: npm answered version ${JSON.stringify(r.value)} for ${spec}.`);
    console.log(`${spec} is already on npm; skipping.`);
    setOutput("skip", "true");
    return 0;
  }
  if (r.kind === "absent") {
    console.log(`${spec} is not on npm; it will be published.`);
    setOutput("skip", "false");
    return 0;
  }
  console.error(`Could not tell whether ${spec} is on npm after ${PROBE_TRIES} tries (${r.detail}). Not treating that as absent; nothing was built or published.`);
  return 1;
}

function publish([tgz]) {
  if (!tgz) throw new Refusal("usage: npm-publish.mjs publish <path/to/package.tgz>");
  const { name, version } = packageId();
  const spec = `${name}@${version}`;
  const integrity = `sha512-${createHash("sha512").update(readFileSync(tgz)).digest("base64")}`;
  console.log(`Publishing ${spec} from ${tgz} (${integrity})`);

  // stdio inherited: npm's own output, and the OIDC exchange, are untouched.
  const p = spawnSync("npm", ["publish", tgz, "--access", "public"], { stdio: "inherit" });
  if (p.status === 0) {
    console.log(`==> ${spec} published to npm.`);
    return 0;
  }

  console.error(`npm publish exited ${p.status ?? `on ${p.error?.message ?? p.signal}`}; probing the registry once more.`);
  const r = view(spec, "dist.integrity", envInt("PROBE_RETRY_DELAY_SECONDS", 5));
  if (r.kind === "found" && r.value === integrity) {
    console.log(`==> ${spec} already published, same artifact (${integrity}).`);
    return 0;
  }
  if (r.kind === "found") {
    console.error(`==> npm publish failed and ${spec} is on npm with a DIFFERENT artifact: registry ${r.value}, packed here ${integrity}.`);
  } else if (r.kind === "absent") {
    console.error(`==> npm publish failed and ${spec} is ABSENT from npm.`);
  } else {
    console.error(`==> npm publish failed and the registry could not be read back (${r.detail}).`);
  }
  return 1;
}

main({
  "resolve-tag": () => resolveTagCommand(),
  probe: () => probe(),
  publish: (args) => publish(args),
});
