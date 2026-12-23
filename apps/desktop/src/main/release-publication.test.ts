import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// Plain-Node publisher; these workflows use actual local Git and subprocess transports.
// GitHub and package compilation are intentionally offline substitutes, not release evidence.
// @ts-expect-error Repository scripts intentionally have no TypeScript declarations.
import { publishNativeRelease } from "../../../../scripts/release.mjs";

const OTHER = "c".repeat(40);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface FixtureOptions {
  release?: boolean;
  tagCommit?: string;
  annotatedTag?: boolean;
  malformedTagReference?: boolean;
  targetCommit?: string;
  authDenied?: boolean;
  dirtyBuild?: boolean;
  moveSourceDuringBuild?: boolean;
  moveTagDuringBuild?: boolean;
  removeTagDuringBuild?: boolean;
  moveTargetDuringBuild?: boolean;
  /** The package build records this source commit instead of the one the release passed it. */
  buildSourceCommit?: string;
  /** The package build records a different dependency lock. */
  buildChangesLock?: boolean;
  existingArchive?: boolean;
  missingChecksum?: boolean;
  existingDmg?: boolean;
  remoteDigest?: string;
  dmgBuildProducesNothing?: boolean;
}

function fixture(options: FixtureOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "promi-release-workflow-"));
  roots.push(root);
  const repositoryRoot = join(root, "repo");
  const remote = join(root, "remote.git");
  const bin = join(root, "bin");
  mkdirSync(repositoryRoot);
  mkdirSync(bin);
  const stateFile = join(root, "state.json");
  const callsFile = join(root, "calls.jsonl");
  writeFileSync(callsFile, "");
  writeFileSync(join(repositoryRoot, "package.json"), '{"name":"release-fixture","version":"1.0.1"}\n');
  mkdirSync(join(repositoryRoot, "apps/desktop"), { recursive: true });
  writeFileSync(join(repositoryRoot, "apps/desktop/package.json"), '{"version":"1.0.1"}\n');
  writeFileSync(join(repositoryRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  // Build output must be ignored just like the real checkout; tracked-source edits still fail.
  writeFileSync(join(repositoryRoot, ".gitignore"), "dist/\napps/desktop/dist/\n");
  const git = (args: string[]) => execFileSync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", repositoryRoot, ...args,
  ], { encoding: "utf8", stdio: "pipe" }).trim();
  execFileSync("git", ["init", "--bare", remote], { stdio: "pipe" });
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Release Test"]);
  git(["config", "user.email", "release-test@example.invalid"]);
  git(["add", "."]);
  // Ordinary upstream history: no special provenance trailer is needed.
  git(["commit", "-m", "Release fixture"]);
  git(["remote", "add", "origin", remote]);
  git(["push", "-u", "origin", "main"]);
  const sourceCommit = git(["rev-parse", "HEAD"]);
  writeFileSync(stateFile, JSON.stringify({
    ...options,
    sourceCommit,
    targetCommit: options.targetCommit ?? sourceCommit,
    tagCommit: options.tagCommit === "source" ? sourceCommit : options.tagCommit,
  }));

  const executable = (name: string, body: string) => {
    const path = join(bin, name);
    writeFileSync(path, `#!${process.execPath}\n${body}`);
    chmodSync(path, 0o755);
  };
  executable("gh", `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const state = JSON.parse(fs.readFileSync(process.env.RELEASE_TEST_STATE, 'utf8'));
    fs.appendFileSync(process.env.RELEASE_TEST_CALLS, JSON.stringify({ command: 'gh', args }) + '\\n');
    const fail = (text) => { console.error(text); process.exit(1); };
    if (args[0] === 'auth') {
      if (state.authDenied) fail('not authenticated');
      process.exit(0);
    }
    if (args[0] === 'api') {
      if (!args[1].startsWith('repos/aryan-mann/promi/')) fail('unexpected repository');
      if (args[1].includes('/git/ref/tags/')) {
        if (!state.tagCommit) fail('HTTP 404');
        if (state.malformedTagReference) console.log('tree invalid');
        else console.log((state.annotatedTag ? 'tag ' : 'commit ') + state.tagCommit);
      } else if (args[1].includes('/git/tags/')) {
        console.log('commit ' + state.tagCommit);
      } else if (args[1] === 'repos/aryan-mann/promi/commits/main' && args.at(-1) === '.sha') {
        console.log(state.targetCommit);
      } else fail('unexpected api call');
      process.exit(0);
    }
    if (args[args.indexOf('--repo') + 1] !== 'aryan-mann/promi') fail('unexpected repository');
    if (args[0] === 'release' && args[1] === 'view') {
      if (!state.release) fail('release not found');
      console.log(JSON.stringify({ assets: state.assets || [], isDraft: Boolean(state.isDraft), tagName: 'v1.0.1' }));
    } else if (args[0] === 'release' && args[1] === 'download') {
      const name = args[args.indexOf('--pattern') + 1];
      const destination = args[args.indexOf('--output') + 1];
      fs.copyFileSync(require('node:path').join(process.env.RELEASE_TEST_REPO, 'dist/package', name), destination);
    } else if (args[0] === 'release' && args[1] === 'create') {
      state.release = true;
      state.isDraft = true;
      state.tagCommit = state.sourceCommit;
      fs.writeFileSync(process.env.RELEASE_TEST_STATE, JSON.stringify(state));
    } else if (args[0] === 'release' && ['upload', 'edit'].includes(args[1])) {
      process.exit(0);
    } else fail('unexpected gh call');
  `);
  executable("pnpm", `
    const fs = require('node:fs');
    const path = require('node:path');
    const crypto = require('node:crypto');
    const args = process.argv.slice(2);
    const state = JSON.parse(fs.readFileSync(process.env.RELEASE_TEST_STATE, 'utf8'));
    fs.appendFileSync(process.env.RELEASE_TEST_CALLS, JSON.stringify({ command: 'pnpm', args }) + '\\n');
    if (args.includes('package:mac')) {
      if (state.dmgBuildProducesNothing) process.exit(0);
      const directory = path.join(process.cwd(), 'apps/desktop/dist');
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, 'Promi-1.0.1-' + process.arch + '.dmg'), 'inert fresh DMG fixture');
      process.exit(0);
    }
    const directory = path.join(process.cwd(), 'dist/package');
    fs.mkdirSync(directory, { recursive: true });
    const name = 'promi-' + process.platform + '-' + process.arch + '.tar.gz';
    // A real archive holding the identity files the release checks; no application code.
    const lock = path.join(process.cwd(), 'pnpm-lock.yaml');
    const lockfileSha256 = crypto.createHash('sha256')
      .update(state.buildChangesLock ? fs.readFileSync(lock, 'utf8') + 'changed: true\\n' : fs.readFileSync(lock)).digest('hex');
    const staging = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'release-fixture-bundle-'));
    fs.mkdirSync(path.join(staging, 'promi'));
    fs.writeFileSync(path.join(staging, 'promi/VERSION'), '1.0.1\\n');
    fs.writeFileSync(path.join(staging, 'promi/RELEASE.json'), JSON.stringify({
      schema: 1, version: '1.0.1', sourceCommit: state.buildSourceCommit || process.env.PROMI_RELEASE_SOURCE_COMMIT,
      sourceDirty: false, lockfileSha256, piCodingAgent: '1.3.0', node: null,
      platform: process.platform, architecture: process.arch,
    }));
    const exec = require('node:child_process').execFileSync;
    exec('tar', ['-czf', path.join(directory, name), '-C', staging, 'promi']);
    fs.rmSync(staging, { recursive: true, force: true });
    const payload = fs.readFileSync(path.join(directory, name));
    fs.writeFileSync(path.join(directory, name + '.sha256'), crypto.createHash('sha256').update(payload).digest('hex') + '  ' + name + '\\n');
    if (state.dirtyBuild) fs.appendFileSync(path.join(process.cwd(), 'package.json'), ' ');
    if (state.moveSourceDuringBuild) {
      fs.appendFileSync(path.join(process.cwd(), 'pnpm-lock.yaml'), 'changed: true\\n');
      exec('git', ['-c', 'core.hooksPath=/dev/null', 'add', 'pnpm-lock.yaml']);
      exec('git', ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Concurrent edit']);
      exec('git', ['-c', 'core.hooksPath=/dev/null', 'push']);
    }
    if (state.moveTagDuringBuild) state.tagCommit = '${OTHER}';
    if (state.removeTagDuringBuild) delete state.tagCommit;
    if (state.moveTargetDuringBuild) state.targetCommit = '${OTHER}';
    fs.writeFileSync(process.env.RELEASE_TEST_STATE, JSON.stringify(state));
  `);
  const calls = () => readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { command: string; args: string[] });
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    RELEASE_TEST_STATE: stateFile,
    RELEASE_TEST_CALLS: callsFile,
    RELEASE_TEST_REPO: repositoryRoot,
  };
  if (options.existingArchive || options.existingDmg) {
    const name = `promi-${process.platform}-${process.arch}.tar.gz`;
    execFileSync(join(bin, "pnpm"), ["run", "package"], {
      cwd: repositoryRoot, env: { ...env, PROMI_RELEASE_SOURCE_COMMIT: sourceCommit },
    });
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    state.assets = options.existingDmg
      ? [{ name: `Promi-1.0.1-${process.arch}.dmg` }]
      : [{ name, digest: options.remoteDigest }, ...(options.missingChecksum ? [] : [{ name: `${name}.sha256` }])];
    writeFileSync(stateFile, JSON.stringify(state));
    writeFileSync(callsFile, "");
  }
  const publish = () => publishNativeRelease({ repositoryRoot, env, log: () => {} });
  return { publish, calls, sourceCommit, git, repositoryRoot };
}

const writes = (calls: { command: string; args: string[] }[]) => calls.filter((call) =>
  call.command === "gh" && call.args[0] === "release" && ["create", "upload", "edit"].includes(call.args[1] ?? ""),
);

// Transport and compilation are offline substitutes on each native runner, never real artifacts.
describe.skipIf(!["linux", "darwin"].includes(process.platform))("release source identity workflows", () => {
  it("refuses completing an existing release from another source before building", async () => {
    const test = fixture({ release: true, tagCommit: OTHER });
    await expect(test.publish()).rejects.toThrow(/different source revision/);
    expect(test.calls().some((call) => call.command === "pnpm")).toBe(false);
    expect(writes(test.calls())).toEqual([]);
  });

  it("fails closed for a release without a tag or an invalid tag object", async () => {
    for (const options of [
      { release: true },
      { release: true, tagCommit: "source", malformedTagReference: true },
    ]) {
      const test = fixture(options);
      await expect(test.publish()).rejects.toThrow(/no Git tag|valid commit/);
      expect(writes(test.calls())).toEqual([]);
      expect(test.calls().some((call) => call.command === "pnpm")).toBe(false);
    }
  });

  it("requires the upstream destination branch to match the clean pushed checkout", async () => {
    const test = fixture({ targetCommit: OTHER });
    await expect(test.publish()).rejects.toThrow(/release target.*does not match checkout/);
    expect(writes(test.calls())).toEqual([]);
    expect(test.calls().some((call) => call.command === "pnpm")).toBe(false);
  });

  it("retains branch, cleanliness, pushed-source and GitHub-login prerequisites", async () => {
    for (const kind of ["branch", "dirty", "unpushed", "auth"] as const) {
      const test = fixture({ authDenied: kind === "auth" });
      if (kind === "branch") test.git(["checkout", "-b", "work"]);
      if (kind === "dirty" || kind === "unpushed") {
        writeFileSync(join(test.repositoryRoot, "pnpm-lock.yaml"), "changed: true\n");
        if (kind === "unpushed") {
          test.git(["add", "."]);
          test.git(["commit", "-m", "Not pushed"]);
        }
      }
      await expect(test.publish()).rejects.toThrow(/published from main|local changes|match origin\/main|gh auth status/);
      expect(writes(test.calls())).toEqual([]);
      expect(test.calls().some((call) => call.command === "pnpm")).toBe(false);
    }
  });

  it("creates a fresh upstream release targeting the actual immutable source commit", async () => {
    const test = fixture();
    await expect(test.publish()).resolves.toMatchObject({ sourceCommit: test.sourceCommit, targetCommit: test.sourceCommit, tag: "v1.0.1" });
    const create = writes(test.calls()).find((call) => call.args[1] === "create");
    expect(create?.args).toContain(test.sourceCommit);
    expect(create?.args).toContain("aryan-mann/promi");
    expect(create?.args).toContain(`Promi v1.0.1.\n\nBuilt from commit ${test.sourceCommit}.`);
    expect(writes(test.calls()).map((call) => call.args[1])).toEqual(["create", "upload", "edit"]);
  });

  it.each([false, true])("allows missing-platform assets only for the same source tag (annotated=%s)", async (annotatedTag) => {
    const test = fixture({ release: true, tagCommit: "source", annotatedTag });
    await expect(test.publish()).resolves.toMatchObject({ sourceCommit: test.sourceCommit, targetCommit: test.sourceCommit });
    expect(writes(test.calls()).map((call) => call.args[1])).toEqual(["upload"]);
  });

  it("refuses tracked source edits or a new pushed source commit during compilation before any GitHub write", async () => {
    for (const options of [{ dirtyBuild: true }, { moveSourceDuringBuild: true }]) {
      const test = fixture(options);
      await expect(test.publish()).rejects.toThrow(/local changes|Source revision changed/);
      expect(test.calls().some((call) => call.command === "pnpm")).toBe(true);
      expect(writes(test.calls())).toEqual([]);
    }
  });

  it("refuses an archive recording another source revision or dependency lock before any GitHub write", async () => {
    for (const [options, message] of [
      [{ buildSourceCommit: OTHER }, /records sourceCommit/],
      [{ buildChangesLock: true }, /records lockfileSha256/],
    ] as const) {
      const test = fixture(options);
      await expect(test.publish()).rejects.toThrow(message);
      expect(test.calls().some((call) => call.command === "pnpm")).toBe(true);
      expect(writes(test.calls())).toEqual([]);
    }
  });

  it("refuses a concurrently moved or removed tag before uploading the built assets", async () => {
    for (const options of [{ moveTagDuringBuild: true }, { removeTagDuringBuild: true }]) {
      const test = fixture({ release: true, tagCommit: "source", ...options });
      await expect(test.publish()).rejects.toThrow(/moved while preparing|disappeared while preparing/);
      expect(writes(test.calls())).toEqual([]);
    }
  });

  it.each([false, true])("validates existing CLI archive identity before reuse or checksum repair (missing=%s)", async missingChecksum => {
    const test = fixture({ release: true, tagCommit: "source", existingArchive: true, missingChecksum, buildSourceCommit: OTHER });
    await expect(test.publish()).rejects.toThrow(/records sourceCommit/);
    expect(writes(test.calls())).toEqual([]);
    expect(test.calls().some(call => call.command === "pnpm")).toBe(false);
  });

  it.each([false, true])("accepts an existing CLI archive only with matching source and lock (missing=%s)", async missingChecksum => {
    const test = fixture({ release: true, tagCommit: "source", existingArchive: true, missingChecksum });
    await expect(test.publish()).resolves.toMatchObject({ sourceCommit: test.sourceCommit });
    expect(test.calls().some(call => call.command === "pnpm" && call.args.includes("package"))).toBe(false);
  });

  it("checks remote archive bytes against the GitHub digest and dependency lock", async () => {
    for (const options of [{ remoteDigest: `sha256:${"0".repeat(64)}` }, { buildChangesLock: true }]) {
      const test = fixture({ release: true, tagCommit: "source", existingArchive: true, ...options });
      await expect(test.publish()).rejects.toThrow(/GitHub digest|records lockfileSha256/);
      expect(writes(test.calls())).toEqual([]);
    }
  });

  it.skipIf(process.platform !== "darwin")("does not publish stale DMG output when a build produces nothing", async () => {
    const test = fixture({ dmgBuildProducesNothing: true });
    const directory = join(test.repositoryRoot, "apps/desktop/dist");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `Promi-1.0.1-${process.arch}.dmg`), "stale output");
    await expect(test.publish()).rejects.toThrow(/did not create.*dmg/);
    expect(writes(test.calls())).toEqual([]);
  });

  it.skipIf(process.platform !== "darwin")("refuses to certify or repair an existing DMG without embedded source identity", async () => {
    const test = fixture({ release: true, tagCommit: "source", existingDmg: true });
    await expect(test.publish()).rejects.toThrow(/Cannot verify source identity of existing.*dmg/);
    expect(writes(test.calls())).toEqual([]);
  });

  it("refuses an upstream target that moves during the build before any GitHub write", async () => {
    const test = fixture({ moveTargetDuringBuild: true });
    await expect(test.publish()).rejects.toThrow(/Release target changed/);
    expect(writes(test.calls())).toEqual([]);
  });
});
