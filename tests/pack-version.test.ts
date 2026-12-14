import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { basename, join } from "path";
import { tmpdir } from "os";

// Release-version regression (rolling issue #37): the version in the repo's
// package.json is the release version, and the tarball `npm pack` produces must
// carry it in every manifest it ships and in what the command it installs
// prints for --version. That command is whatever file the PACKED package.json
// names in `bin` for "agent-optimizer" — resolved from the archive's own
// manifest, never assumed to be dist/cli.js — so a bin entry moved to another
// file is followed to that file.
//
// Everything is read back out of a real .tgz, never from the working tree:
//   - the real archive is `npm run build` (tsc) + `npm pack` of this repo;
//   - the mismatch fixtures are that archive's own contents, copied to a temp
//     directory, changed in one place and packed again, so each probe is shown
//     to follow the archive it is given. A fixture's command file is looked up
//     in the fixture's own package.json too, so the controls keep meaning what
//     they say if this repo's bin moves to another file or becomes a string.
//
// Offline and local: npm runs with offline=true and a throwaway cache, nothing
// is published or installed, and every archive lives under one temp directory.
//
// Not covered here (scripts/ci/verify-pack-manifest.mjs and ci.yml own these):
// the tarball's file list, and the plugin bundle. `npm pack` runs with
// --ignore-scripts because prepack also bundles the OpenClaw plugin, whose build
// dependencies are not installed when Vitest runs; no manifest and no part of
// dist/cli.js comes from that step. The archive CI finally packs WITH prepack
// is checked by verify-pack-manifest.mjs for the same three manifest versions
// and for the presence of its bin target; it is not executed there.

const REPO = process.cwd();
const RELEASE: string = JSON.parse(readFileSync(join(REPO, "package.json"), "utf-8")).version;

const ROOT_MANIFEST = "package.json";
const PLUGIN_PACKAGE = "openclaw-plugin/package.json";
const PLUGIN_MANIFEST = "openclaw-plugin/openclaw.plugin.json";
const BIN_NAME = "agent-optimizer";
/** What the file the packed manifest installs as `agent-optimizer` prints for --version. */
const BIN_VERSION = `bin ${BIN_NAME} --version`;

type Versions = Record<string, string>;

const allAt = (version: string): Versions => ({
  [ROOT_MANIFEST]: version,
  [PLUGIN_PACKAGE]: version,
  [PLUGIN_MANIFEST]: version,
  [BIN_VERSION]: version,
});

let TMP: string;
let NPM_ENV: NodeJS.ProcessEnv;
/** The real archive, unpacked and left untouched: the source of every fixture. */
let PRISTINE: string;
let REAL_TGZ: string;

function run(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): string {
  const r = spawnSync(cmd, args, {
    ...opts,
    encoding: "utf-8",
    // A hung child must fail fast (SIGKILL) rather than stall CI.
    timeout: 120_000,
    killSignal: "SIGKILL",
  });
  if (r.error || r.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed (status ${r.status}, signal ${r.signal})` +
        `${r.error ? `: ${r.error.message}` : ""}\n${r.stdout}\n${r.stderr}`,
    );
  }
  return r.stdout;
}

/** `npm pack` the package in `dir` into the empty directory `dest`; returns the one .tgz. */
function pack(dir: string, dest: string): string {
  mkdirSync(dest, { recursive: true });
  run("npm", ["pack", "--ignore-scripts", "--pack-destination", dest], { cwd: dir, env: NPM_ENV });
  const tgz = readdirSync(dest).filter((f) => f.endsWith(".tgz"));
  expect(tgz).toHaveLength(1);
  return join(dest, tgz[0]);
}

/** Unpack `tgz` into the new directory `into`; returns the unpacked package root. */
function unpack(tgz: string, into: string): string {
  mkdirSync(into, { recursive: true });
  run("tar", ["-xzf", tgz, "-C", into], { cwd: into, env: { PATH: process.env.PATH } });
  return join(into, "package");
}

/**
 * The file a packed package.json installs as the `agent-optimizer` command,
 * relative to the package root. `bin` is either a string (one command, named
 * after the package) or a map of command names; a map without an
 * `agent-optimizer` entry installs no such command and is an error.
 */
function binTarget(manifest: { bin?: unknown }): string {
  const { bin } = manifest;
  const target = typeof bin === "string" ? bin : (bin as Record<string, unknown> | null | undefined)?.[BIN_NAME];
  if (typeof target !== "string" || !target) {
    throw new Error(`packed package.json has no bin entry for "${BIN_NAME}" (bin is ${JSON.stringify(bin)})`);
  }
  return target;
}

/** The command file of the package unpacked in `pkgDir`, per its own package.json (today dist/cli.js). */
function binOf(pkgDir: string): string {
  return binTarget(JSON.parse(readFileSync(join(pkgDir, ROOT_MANIFEST), "utf-8"))).replace(/^\.\//, "");
}

/** The versions an archive carries: its three manifests and what its installed command prints. */
function versionsIn(tgz: string, into: string): Versions {
  const pkgDir = unpack(tgz, into);
  const manifest = (rel: string): string => JSON.parse(readFileSync(join(pkgDir, rel), "utf-8")).version;
  const bin = binOf(pkgDir);

  // The archive ships no node_modules. Point the unpacked package at the repo's
  // installed runtime dependencies so its CLI can start; nothing is installed.
  symlinkSync(join(REPO, "node_modules"), join(pkgDir, "node_modules"), "dir");
  const home = join(into, "home");
  mkdirSync(home);
  const cli = run(process.execPath, [join(pkgDir, bin), "--version"], {
    cwd: pkgDir,
    env: { PATH: process.env.PATH, HOME: home, NO_COLOR: "1", FORCE_COLOR: "0" },
  });

  return {
    [ROOT_MANIFEST]: manifest(ROOT_MANIFEST),
    [PLUGIN_PACKAGE]: manifest(PLUGIN_PACKAGE),
    [PLUGIN_MANIFEST]: manifest(PLUGIN_MANIFEST),
    [BIN_VERSION]: cli.trim(),
  };
}

/** Copy the real archive's contents, change them, pack the copy, read its versions back. */
function fixtureVersions(name: string, mutate: (pkgDir: string) => void): Versions {
  const pkgDir = join(TMP, name, "package");
  cpSync(PRISTINE, pkgDir, { recursive: true });
  mutate(pkgDir);
  return versionsIn(pack(pkgDir, join(TMP, name, "out")), join(TMP, name, "unpacked"));
}

function setFields(pkgDir: string, rel: string, fields: Record<string, unknown>): void {
  const path = join(pkgDir, rel);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), ...fields }, null, 2));
}

function setVersion(pkgDir: string, rel: string, version: string): void {
  setFields(pkgDir, rel, { version });
}

const OTHER = "9.9.9-fixture";
/** A command file that prints a version of its own. */
const STALE_COMMAND = `#!/usr/bin/env node\nconsole.log(${JSON.stringify(OTHER)});\n`;

/** Replace the package's command file, wherever its manifest says that is. */
function staleCommand(pkgDir: string): void {
  writeFileSync(join(pkgDir, binOf(pkgDir)), STALE_COMMAND);
}

/** Add a stale command next to the package's own (so it is packed too); returns its path. */
function writeWrapper(pkgDir: string): string {
  const wrapper = `${binOf(pkgDir)}.stale-wrapper.js`;
  writeFileSync(join(pkgDir, wrapper), STALE_COMMAND);
  return wrapper;
}

/** The real archive's command file, as the package unpacked in `pkgDir` ships it. */
const realCommandIn = (pkgDir: string): string => readFileSync(join(pkgDir, binOf(PRISTINE)), "utf-8");
const unpacked = (name: string): string => join(TMP, name, "unpacked", "package");

beforeAll(() => {
  TMP = mkdtempSync(join(tmpdir(), "pack-version-"));
  NPM_ENV = {
    ...process.env,
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    npm_config_cache: join(TMP, "npm-cache"),
  };
  // The shipped CLI is tsc output: build it with the package's own script.
  run("npm", ["run", "build"], { cwd: REPO, env: NPM_ENV });
  REAL_TGZ = pack(REPO, join(TMP, "real", "out"));
  PRISTINE = unpack(REAL_TGZ, join(TMP, "real", "pristine"));
}, 240_000);

afterAll(() => {
  if (TMP) rmSync(TMP, { recursive: true, force: true });
});

describe("packed release version — the real archive", () => {
  it("carries the package.json release version in every shipped manifest and in its bin command's --version", () => {
    expect(RELEASE).toMatch(/^\d+\.\d+\.\d+/);
    expect(versionsIn(REAL_TGZ, join(TMP, "real", "unpacked"))).toEqual(allAt(RELEASE));
  }, 120_000);
});

describe("packed release version — mismatch fixtures built from the real archive", () => {
  it("a packed root package.json at another version shows in the manifest and in the shipped CLI's --version", () => {
    const got = fixtureVersions("root-manifest", (dir) => setVersion(dir, ROOT_MANIFEST, OTHER));
    expect(got).toEqual({ ...allAt(RELEASE), [ROOT_MANIFEST]: OTHER, [BIN_VERSION]: OTHER });
  }, 120_000);

  it("a packed openclaw-plugin/package.json at another version shows as that manifest alone", () => {
    const got = fixtureVersions("plugin-package", (dir) => setVersion(dir, PLUGIN_PACKAGE, OTHER));
    expect(got).toEqual({ ...allAt(RELEASE), [PLUGIN_PACKAGE]: OTHER });
  }, 120_000);

  it("a packed openclaw-plugin/openclaw.plugin.json at another version shows as that manifest alone", () => {
    const got = fixtureVersions("plugin-manifest", (dir) => setVersion(dir, PLUGIN_MANIFEST, OTHER));
    expect(got).toEqual({ ...allAt(RELEASE), [PLUGIN_MANIFEST]: OTHER });
  }, 120_000);

  it("a packed command file that prints its own version shows as --version alone, with every manifest correct", () => {
    const got = fixtureVersions("stale-cli", staleCommand);
    expect(got).toEqual({ ...allAt(RELEASE), [BIN_VERSION]: OTHER });
  }, 120_000);

  it("a packed bin entry moved to a file that prints its own version shows as --version, with the original file untouched", () => {
    const got = fixtureVersions("moved-bin", (dir) => {
      setFields(dir, ROOT_MANIFEST, { bin: { [BIN_NAME]: `./${writeWrapper(dir)}` } });
    });
    expect(got).toEqual({ ...allAt(RELEASE), [BIN_VERSION]: OTHER });
    // The original entry point is still shipped, byte for byte: only the
    // manifest's bin entry says it is no longer the command users get.
    expect(realCommandIn(unpacked("moved-bin"))).toBe(realCommandIn(PRISTINE));
  }, 120_000);

  it("the string form of bin is followed to its file as well", () => {
    const got = fixtureVersions("string-bin", (dir) => {
      setFields(dir, ROOT_MANIFEST, { bin: writeWrapper(dir) });
    });
    expect(got).toEqual({ ...allAt(RELEASE), [BIN_VERSION]: OTHER });
    expect(realCommandIn(unpacked("string-bin"))).toBe(realCommandIn(PRISTINE));
  }, 120_000);

  it("the stale-command control follows a package whose bin is a string naming another file", () => {
    // What a legitimate move of this repo's bin looks like: a new entry file
    // that runs the CLI, named by a string-form bin.
    const moveBin = (dir: string): void => {
      const entry = `${binOf(dir)}.entry.js`;
      writeFileSync(join(dir, entry), `#!/usr/bin/env node\nimport ${JSON.stringify(`./${basename(binOf(dir))}`)};\n`);
      setFields(dir, ROOT_MANIFEST, { bin: `./${entry}` });
    };
    expect(fixtureVersions("moved-package", moveBin)).toEqual(allAt(RELEASE));

    const got = fixtureVersions("moved-package-stale", (dir) => {
      moveBin(dir);
      staleCommand(dir);
    });
    expect(got).toEqual({ ...allAt(RELEASE), [BIN_VERSION]: OTHER });
    // The control replaced the new entry file, not the file bin used to name.
    expect(realCommandIn(unpacked("moved-package-stale"))).toBe(realCommandIn(PRISTINE));
  }, 120_000);

  it("a packed manifest with no agent-optimizer bin entry is an error, not a fallback to the usual file", () => {
    const noEntry = /packed package\.json has no bin entry for "agent-optimizer"/;
    expect(() =>
      fixtureVersions("renamed-bin", (dir) => setFields(dir, ROOT_MANIFEST, { bin: { "something-else": binOf(dir) } })),
    ).toThrow(noEntry);
    expect(() => fixtureVersions("no-bin", (dir) => setFields(dir, ROOT_MANIFEST, { bin: undefined }))).toThrow(noEntry);
  }, 120_000);
});
