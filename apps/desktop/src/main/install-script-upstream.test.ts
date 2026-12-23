import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
const installer = resolve(import.meta.dirname, "../../../../scripts/install.sh");
const supported = (process.platform === "darwin" || process.platform === "linux") &&
  (process.arch === "arm64" || process.arch === "x64");

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-installer-upstream-"));
  roots.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  const payload = join(root, "payload/promi");
  const installRoot = join(root, "install");
  const calls = join(root, "calls.jsonl");
  for (const directory of [home, bin, payload]) mkdirSync(directory, { recursive: true });
  const executable = (path: string, body: string) => {
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  };
  const launched = join(root, "launched");
  executable(join(payload, "promi"), `#!/bin/sh\nprintf launched > '${launched}'\n`);
  writeFileSync(join(payload, "VERSION"), "1.0.1\n");
  const identity = {
    schema: 1, version: "1.0.1", sourceCommit: "a".repeat(40), sourceDirty: false,
    lockfileSha256: "b".repeat(64), platform: process.platform, architecture: process.arch,
  };
  writeFileSync(join(payload, "RELEASE.json"), JSON.stringify(identity));
  const asset = `promi-${process.platform}-${process.arch}.tar.gz`;
  const archive = join(root, asset);
  const metadata = {
    tag_name: "v1.0.1", draft: false, prerelease: false,
    assets: [asset, `${asset}.sha256`].map(name => ({ name, state: "uploaded",
      browser_download_url: `https://github.com/aryan-mann/promi/releases/download/v1.0.1/${name}`,
      digest: null as string | null })),
  };
  const saveMetadata = () => writeFileSync(join(root, "release.json"), JSON.stringify(metadata));
  saveMetadata();
  writeFileSync(join(root, "commit.json"), JSON.stringify({ sha: identity.sourceCommit }));
  const pack = () => {
    execFileSync("tar", ["-czf", archive, "-C", join(root, "payload"), "promi"]);
    writeFileSync(`${archive}.sha256`, `${createHash("sha256").update(readFileSync(archive)).digest("hex")}  ${asset}\n`);
  };
  pack();
  writeFileSync(calls, "");
  // Both transports fail closed for unexpected requests; no network is used by these fixtures.
  const transport = `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const kind = path.basename(process.argv[1]);
const root = process.env.INSTALL_TEST_ROOT;
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify({kind, args}) + '\\n');
function data(endpoint) {
  if (process.env.INSTALL_TEST_FAIL && endpoint.includes(process.env.INSTALL_TEST_FAIL)) {
    console.error('HTTP 404/403/500: synthetic-token-must-not-be-logged'); process.exit(22);
  }
  if (['releases/latest', 'releases/tags/v1.0.1'].includes(endpoint)) return fs.readFileSync(path.join(root, 'release.json'));
  if (endpoint === 'commits/v1.0.1') return fs.readFileSync(path.join(root, 'commit.json'));
  throw Error('Unexpected endpoint');
}
if (kind === 'gh') {
  if (args[0] === 'auth') process.exit(Number(process.env.INSTALL_TEST_AUTH_STATUS || 0));
  if (args[0] === 'api' && args[1] === '--hostname' && args[2] === 'github.com') {
    const prefix = 'repos/aryan-mann/promi/';
    if (!args[3].startsWith(prefix)) process.exit(80);
    process.stdout.write(data(args[3].slice(prefix.length)));
  } else if (args[0] === 'release' && args[1] === 'download' && args[2] === 'v1.0.1' &&
      args[args.indexOf('--repo') + 1] === 'aryan-mann/promi') {
    const destination = args[args.indexOf('--dir') + 1];
    for (const name of [process.env.INSTALL_TEST_ASSET, process.env.INSTALL_TEST_ASSET + '.sha256'])
      fs.copyFileSync(path.join(root, name), path.join(destination, name));
  } else process.exit(80);
} else {
  if (args[0] !== '-q' || !args.includes('--fail') || !args.includes('--location') ||
      args[args.indexOf('--proto') + 1] !== '=https' || args[args.indexOf('--proto-redir') + 1] !== '=https' ||
      args.some(arg => /authorization|synthetic-token|--location-trusted/i.test(arg))) process.exit(81);
  const url = args.at(-1);
  const destination = args[args.indexOf('--output') + 1];
  const api = 'https://api.github.com/repos/aryan-mann/promi/';
  const download = 'https://github.com/aryan-mann/promi/releases/download/v1.0.1/';
  if (url.startsWith(api)) fs.writeFileSync(destination, data(url.slice(api.length)));
  else if (url.startsWith(download) && [process.env.INSTALL_TEST_ASSET, process.env.INSTALL_TEST_ASSET + '.sha256'].includes(url.slice(download.length))) {
    if (process.env.INSTALL_TEST_FAIL === 'download') { console.error('synthetic-token-must-not-be-logged'); process.exit(22); }
    fs.copyFileSync(path.join(root, url.slice(download.length)), destination);
  } else process.exit(82);
}
`;
  for (const command of ["gh", "curl"]) executable(join(bin, command), `#!${process.execPath}\n${transport}`);
  executable(join(bin, "df"), `#!/bin/sh
case "$1" in
  -Pi) printf 'Filesystem Inodes IUsed IFree IUse%% Mounted on\nfake 1000000 1 999999 1%% /\n' ;;
  *) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfake 9999999 1 9999998 1%% /\n' ;;
esac
`);
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}`, TMPDIR: root, NO_COLOR: "1",
    PROMI_INSTALL_DIR: installRoot, PROMI_BIN_DIR: join(root, "commands"), PROMI_UPGRADE_PID: "",
    PROMI_PROFILE_HOME: "", PROMI_PLUGIN_DIRS: "", PROMI_VERSION: "latest",
    GH_TOKEN: "synthetic-token", GITHUB_TOKEN: "synthetic-token",
    INSTALL_TEST_ROOT: root, INSTALL_TEST_ASSET: asset, INSTALL_TEST_AUTH_STATUS: "0", INSTALL_TEST_FAIL: "",
  };
  const run = (args: string[] = []) => {
    const result = spawnSync("sh", [installer, ...args], { env, encoding: "utf8", timeout: 20_000 });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const transportCalls = (): {kind: string; args: string[]}[] => readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const expectCleanFailure = () => {
    const result = run();
    expect(result.status, result.output).not.toBe(0);
    expect(result.output).not.toContain("synthetic-token");
    expect(existsSync(installRoot)).toBe(false);
    expect(existsSync(launched)).toBe(false);
    expect(readdirSync(root).filter(name => name.startsWith(".promi-install."))).toEqual([]);
    return result;
  };
  return { root, bin, payload, env, run, transportCalls, installRoot, home, launched, asset, archive,
    metadata, identity, saveMetadata, pack, executable, expectCleanFailure };
}

describe.skipIf(!supported)("upstream installer transport (offline)", () => {
  it.each(["latest", "v1.0.1"])("installs public %s anonymously without gh, plugins or startup", version => {
    const test = fixture();
    test.env.PROMI_VERSION = version;
    test.env.INSTALL_TEST_AUTH_STATUS = "1";
    test.metadata.assets[0]!.digest = `sha256:${createHash("sha256").update(readFileSync(test.archive)).digest("hex")}`;
    test.saveMetadata();
    const result = test.run();
    expect(result.status, result.output).toBe(0);
    expect(test.transportCalls().map(call => call.kind)).toEqual(["curl", "curl", "curl", "curl"]);
    expect(test.transportCalls()[0]?.args.at(-1)).toContain(version === "latest" ? "releases/latest" : "releases/tags/v1.0.1");
    expect(readFileSync(join(test.installRoot, "current/VERSION"), "utf8")).toBe("1.0.1\n");
    expect(existsSync(join(test.home, ".well-known/promi"))).toBe(false);
    expect(existsSync(test.launched)).toBe(false);
    expect(readdirSync(test.root).filter(name => name.startsWith(".promi-install."))).toEqual([]);
  });

  it("uses only gh with an explicit authenticated private-release request", () => {
    const test = fixture();
    const result = test.run(["--authenticated"]);
    expect(result.status, result.output).toBe(0);
    expect(test.transportCalls().map(call => call.kind)).toEqual(["gh", "gh", "gh", "gh"]);
    expect(test.transportCalls().at(-1)?.args).toEqual(["release", "download", "v1.0.1", "--repo", "aryan-mann/promi",
      "--pattern", test.asset, "--pattern", `${test.asset}.sha256`, "--dir", expect.any(String), "--clobber"]);
    expect(existsSync(test.launched)).toBe(false);
  });

  it("does not download when requested private authorization fails", () => {
    const test = fixture();
    test.env.INSTALL_TEST_AUTH_STATUS = "1";
    const result = test.run(["--authenticated"]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("gh auth login");
    expect(test.transportCalls()).toHaveLength(1);
    expect(existsSync(test.installRoot)).toBe(false);
  });

  it.each(["releases/", "commits/", "download"])("reports unavailable/private/HTTP failures safely: %s", failure => {
    const test = fixture();
    test.env.INSTALL_TEST_FAIL = failure;
    const result = test.expectCleanFailure();
    expect(result.output).toContain("--authenticated after gh auth login");
  });

  it.each(["v1/../../evil", "v1.0.1?x=y", "v1.0.1\ninjected", "v1.0.1\n", "--help", "v1.0"])("rejects invalid version %s before network", version => {
    const test = fixture();
    test.env.PROMI_VERSION = version;
    test.expectCleanFailure();
    expect(test.transportCalls()).toEqual([]);
  });

  it.each(["tag", "draft", "prerelease", "url", "filename", "duplicate", "digest", "json"])("rejects invalid or malicious release metadata: %s", kind => {
    const test = fixture();
    if (kind === "tag") test.metadata.tag_name = "v1.0.1/../../escape";
    if (kind === "draft") test.metadata.draft = true;
    if (kind === "prerelease") test.metadata.prerelease = true;
    if (kind === "url") test.metadata.assets[0]!.browser_download_url = "https://attacker.invalid/asset";
    if (kind === "filename") test.metadata.assets[0]!.name = "../asset";
    if (kind === "duplicate") test.metadata.assets.push(test.metadata.assets[0]!);
    if (kind === "digest") test.metadata.assets[0]!.digest = "sha256:bad";
    test.saveMetadata();
    if (kind === "json") writeFileSync(join(test.root, "release.json"), "{broken");
    test.expectCleanFailure();
    expect(test.transportCalls()).toHaveLength(1);
  });

  it.each(["missing", "malformed", "symlink", "schema", "sourceCommit", "sourceDirty", "version", "lockfileSha256", "platform", "architecture", "VERSION", "commit", "lock-array"])("requires consistent package identity: %s", kind => {
    const test = fixture();
    const file = join(test.payload, "RELEASE.json");
    if (kind === "missing") rmSync(file);
    else if (kind === "malformed") writeFileSync(file, "{broken");
    else if (kind === "symlink") { rmSync(file); symlinkSync("VERSION", file); }
    else if (kind === "lock-array") writeFileSync(file, JSON.stringify({ ...test.identity, lockfileSha256: [test.identity.lockfileSha256] }));
    else if (kind === "VERSION") writeFileSync(join(test.payload, "VERSION"), "9.9.9");
    else if (kind === "commit") writeFileSync(join(test.root, "commit.json"), JSON.stringify({sha: "c".repeat(40)}));
    else writeFileSync(file, JSON.stringify({ ...test.identity, [kind]: kind === "sourceDirty" ? true : "invalid" }));
    test.pack();
    expect(test.expectCleanFailure().output).toContain("release package identity is invalid");
  });

  it.each(["checksum", "filename", "digest"])("rejects failed checksum/digest validation: %s", kind => {
    const test = fixture();
    if (kind === "digest") { test.metadata.assets[0]!.digest = `sha256:${"0".repeat(64)}`; test.saveMetadata(); }
    else writeFileSync(`${test.archive}.sha256`, `${"0".repeat(64)}  ${kind === "filename" ? "other.tar.gz" : test.asset}\n`);
    expect(test.expectCleanFailure().output).toMatch(/checksum|release digest/);
  });

  it.each(["FreeBSD", "mips"])("rejects unsupported platform or architecture: %s", value => {
    const test = fixture();
    test.executable(join(test.bin, "uname"), `#!/bin/sh\nif [ "$1" = -s ]; then echo ${value === "FreeBSD" ? value : "Linux"}; else echo ${value}; fi\n`);
    test.expectCleanFailure();
    expect(test.transportCalls()).toEqual([]);
  });

  it("rejects archives with installer-control paths before extraction", () => {
    const test = fixture();
    writeFileSync(join(test.root, "payload/tag"), "v9.9.9");
    execFileSync("tar", ["-czf", test.archive, "-C", join(test.root, "payload"), "promi", "tag"]);
    writeFileSync(`${test.archive}.sha256`, `${createHash("sha256").update(readFileSync(test.archive)).digest("hex")}  ${test.asset}\n`);
    expect(test.expectCleanFailure().output).toContain("unsafe paths");
  });
});
