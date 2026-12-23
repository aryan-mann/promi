import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const temporaryRoots: string[] = [];
const repositoryRoot = resolve(import.meta.dirname, "../../../..");
const installer = join(repositoryRoot, "scripts/install.sh");
const supported = process.platform === "darwin" || process.platform === "linux";
const realGit = supported ? execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim() : "git";
const schema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

function executable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-installer-test-"));
  temporaryRoots.push(root);
  const home = join(root, "home");
  const payload = join(root, "payload", "promi");
  const fakeBin = join(root, "bin-tools");
  const installRoot = join(root, "install");
  const binRoot = join(root, "commands");
  const pluginRoot = join(home, ".well-known/promi");
  const calls = join(root, "git-calls.jsonl");
  mkdirSync(payload, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  mkdirSync(home, { recursive: true });
  executable(join(payload, "promi"), "#!/bin/sh\nprintf 'test-promi 0.1.0\\n'\n");
  const architecture = process.arch === "arm64" ? "arm64" : "x64";
  const asset = `promi-${process.platform}-${architecture}.tar.gz`;
  const archive = join(root, asset);
  const identity = (version: string) => ({ schema: 1, version, platform: process.platform, architecture,
    sourceCommit: "a".repeat(40), sourceDirty: false, lockfileSha256: "b".repeat(64) });
  writeFileSync(join(payload, "VERSION"), "0.1.0\n");
  writeFileSync(join(payload, "RELEASE.json"), JSON.stringify(identity("0.1.0")));
  execFileSync("tar", ["-czf", archive, "-C", join(root, "payload"), "promi"]);
  const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex");
  writeFileSync(`${archive}.sha256`, `${checksum}  ${asset}\n`);

  executable(join(fakeBin, "gh"), `#!/bin/sh
set -eu
if [ "$1" = "auth" ]; then exit "\${PROMI_TEST_AUTH_STATUS:-0}"; fi
if [ "$1" = "api" ]; then
  node -e '
    const fs = require("node:fs");
    const tag = "v" + fs.readFileSync(process.env.PROMI_TEST_VERSION_FILE, "utf8").trim();
    const assets = [process.env.PROMI_TEST_ASSET, process.env.PROMI_TEST_ASSET + ".sha256"].map(name => ({ name, state: "uploaded", browser_download_url: "https://github.com/aryan-mann/promi/releases/download/" + tag + "/" + name }));
    console.log(JSON.stringify(process.argv[1].includes("commits/") ? {sha: "a".repeat(40)} : {tag_name: tag, draft: false, prerelease: false, assets}));
  ' "$*"
  exit 0
fi
[ "$1" = "release" ] || exit 80
[ "\${PROMI_TEST_RELEASE_STATUS:-0}" -eq 0 ] || exit 81
destination=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--dir" ]; then shift; destination="$1"; fi
  shift
done
[ -z "\${PROMI_TEST_DOWNLOAD_DIR_FILE:-}" ] || printf '%s\n' "$destination" > "$PROMI_TEST_DOWNLOAD_DIR_FILE"
cp "$PROMI_TEST_ARCHIVE" "$destination/$PROMI_TEST_ASSET"
cp "$PROMI_TEST_ARCHIVE.sha256" "$destination/$PROMI_TEST_ASSET.sha256"
`);
  // All Git operations are local. Unexpected clone URLs fail rather than reach the network.
  executable(join(fakeBin, "git"), `#!${process.execPath}
const { execFileSync } = require('node:child_process');
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.PROMI_TEST_GIT_CALLS, JSON.stringify(args) + '\\n');
const repositories = JSON.parse(process.env.PROMI_TEST_REPOSITORIES);
try {
  if (args.includes('clone')) {
    const url = args.at(-2);
    if (!repositories[url]) throw new Error('Offline fixture: unexpected URL');
    execFileSync(${JSON.stringify(realGit)}, ['-c', 'core.hooksPath=/dev/null', 'clone', '--quiet', '--', repositories[url], args.at(-1)], { stdio: 'pipe' });
    execFileSync(${JSON.stringify(realGit)}, ['-C', args.at(-1), 'remote', 'set-url', 'origin', url]);
    if (process.env.PROMI_TEST_RACE_DEST) {
      mkdirSync(process.env.PROMI_TEST_RACE_DEST, { recursive: true });
      writeFileSync(process.env.PROMI_TEST_RACE_DEST + '/keep', 'concurrent user data');
    }
  } else if (args.includes('ls-remote')) {
    if (process.env.PROMI_TEST_DEPENDENCY_DENIED === '1') process.exit(83);
    process.stdout.write('1234567890123456789012345678901234567890\\tHEAD\\n');
  } else {
    process.stdout.write(execFileSync(${JSON.stringify(realGit)}, args, { stdio: ['ignore', 'pipe', 'pipe'] }));
  }
} catch { process.exit(82); }
`);
  const repositories: Record<string, string> = {};
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
    PROMI_PROFILE_HOME: "",
    PROMI_PLUGIN_DIRS: "",
    PROMI_VERSION: "latest",
    PROMI_BIN_DIR: binRoot,
    PROMI_INSTALL_DIR: installRoot,
    PROMI_TEST_VERSION_FILE: join(payload, "VERSION"),
    PROMI_TEST_ARCHIVE: archive,
    PROMI_TEST_ASSET: asset,
    PROMI_TEST_GIT_CALLS: calls,
    PROMI_TEST_REPOSITORIES: "{}",
  };
  /** A repository with a root plugin.json, or a collection (manifest null) whose plugins come in files. */
  function addRepository(source: string, manifest: unknown = { $schema: schema, name: "example" }, files: Record<string, string> = {}) {
    const directory = join(root, `repository-${Object.keys(repositories).length}`);
    mkdirSync(directory);
    if (manifest !== null) writeFileSync(join(directory, "plugin.json"), JSON.stringify(manifest));
    for (const [name, text] of Object.entries(files)) {
      const path = join(directory, name);
      mkdirSync(resolve(path, ".."), { recursive: true });
      writeFileSync(path, text);
    }
    execFileSync(realGit, ["-c", "core.hooksPath=/dev/null", "init", "--quiet", directory]);
    execFileSync(realGit, ["-C", directory, "add", "."]);
    execFileSync(realGit, ["-C", directory, "-c", "user.name=Installer Test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "Fixture"]);
    repositories[`https://github.com/${source.toLowerCase()}.git`] = directory;
    env.PROMI_TEST_REPOSITORIES = JSON.stringify(repositories);
    return directory;
  }
  function run(args: string[] = []) {
    const result = spawnSync("sh", [installer, "--authenticated", ...args], { encoding: "utf8", env, timeout: 20_000 });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  }
  function gitCalls(): string[][] {
    return existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((line: string) => JSON.parse(line)) : [];
  }
  function expectNoPlugins(): void {
    expect(existsSync(pluginRoot) ? readdirSync(pluginRoot) : []).toEqual([]);
  }
  /** Replace the release the fake GitHub serves: a `promi` command printing `label`, plus extra files. */
  function repackage(label: string, files: Record<string, string> = {}) {
    rmSync(join(root, "payload"), { recursive: true, force: true });
    mkdirSync(payload, { recursive: true });
    executable(join(payload, "promi"), `#!/bin/sh\nprintf '${label}\\n'\n`);
    writeFileSync(join(payload, "VERSION"), files.VERSION ?? "0.1.0\n");
    writeFileSync(join(payload, "RELEASE.json"), JSON.stringify(identity((files.VERSION ?? "0.1.0").trim())));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(payload, name), text);
    execFileSync("tar", ["-czf", archive, "-C", join(root, "payload"), "promi"]);
    const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
    writeFileSync(`${archive}.sha256`, `${sum}  ${asset}\n`);
  }
  return { root, home, fakeBin, pluginRoot, installRoot, binRoot, archive, env, addRepository, run, gitCalls, expectNoPlugins, repackage };
}

describe.skipIf(!supported)("release installer", () => {
  it("downloads, verifies, and installs the native package without a plugin or Git operation", () => {
    const test = fixture();
    const result = test.run();
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("=> Downloading Promi");
    expect(result.output).toContain("=> Verifying package");
    expect(result.output).toMatch(/✓ Installed Promi \S+ at \S+current\./);
    expect(result.output).toContain("start:bg --tailscale");
    expect(realpathSync(join(test.binRoot, "promi"))).toBe(realpathSync(join(test.installRoot, "current/promi")));
    expect(execFileSync(join(test.binRoot, "promi"), { encoding: "utf8" })).toBe("test-promi 0.1.0\n");
    expect(test.gitCalls()).toEqual([]);
    test.expectNoPlugins();
  });

  it("installs multiple generic bundles once, recording source and revision without running setup", () => {
    const test = fixture();
    test.addRepository("company/work-tools", { $schema: schema, name: "work" }, { "setup.sh": "exit 99\n" });
    test.addRepository("other/personal-tools");
    const result = test.run(["--with", "Company/work-tools", "--with", "other/personal-tools", "--with", "company/work-tools"]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("trusted code");
    expect(result.output).toContain("Plugins load the next time Promi starts.");
    expect(result.output).toMatch(/Installed company\/work-tools at [a-f0-9]{7}\n/);
    expect(readdirSync(test.pluginRoot).sort()).toEqual(["personal-tools", "work-tools"]);
    const marker = JSON.parse(readFileSync(join(test.pluginRoot, "work-tools/.git/promi-install.json"), "utf8"));
    expect(marker).toMatchObject({ version: 1, repository: "company/work-tools" });
    expect(marker.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(test.gitCalls().filter(args => args.includes("clone"))).toHaveLength(2);
  });

  it("preserves a managed revision on rerun even if the source moves", () => {
    const test = fixture();
    const source = test.addRepository("example/tools");
    const args = ["--with", "example/tools"];
    expect(test.run(args).status).toBe(0);
    const markerPath = join(test.pluginRoot, "tools/.git/promi-install.json");
    const before = readFileSync(markerPath, "utf8");
    writeFileSync(join(source, "new-file"), "new upstream content");
    execFileSync(realGit, ["-C", source, "add", "."]);
    execFileSync(realGit, ["-C", source, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "New source"]);
    const result = test.run(args);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Kept example/tools");
    expect(readFileSync(markerPath, "utf8")).toBe(before);
    expect(existsSync(join(test.pluginRoot, "tools/new-file"))).toBe(false);
    expect(test.gitCalls().filter(args => args.includes("clone"))).toHaveLength(1);
  });

  it.each(["--with", "--unknown", "--with=https://github.com/example/tools", "--with https://github.com/example/tools", "--with ../tools", "--with example/../tools", "--with example/.hidden", "--with example/", "--with example/-tools"])("rejects invalid arguments: %s", input => {
    const test = fixture();
    const result = test.run(input.split(" "));
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain("Downloading Promi");
    test.expectNoPlugins();
  });

  it("shows help without prerequisites or downloads", () => {
    const test = fixture();
    test.env.PROMI_TEST_AUTH_STATUS = "1";
    expect(test.run(["--help"])).toMatchObject({ status: 0 });
    expect(test.run(["--help"]).output).toContain("--with OWNER/REPO");
  });

  it("fails early with GitHub authentication guidance", () => {
    const test = fixture();
    test.env.PROMI_TEST_AUTH_STATUS = "1";
    const result = test.run();
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("gh auth login");
    expect(result.output).not.toContain("Downloading Promi");
  });

  it("checks the Node floor before installation", () => {
    const test = fixture();
    executable(join(test.fakeBin, "node"), "#!/bin/sh\nexit 1\n");
    const result = test.run();
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Node 22.19 or newer");
    expect(existsSync(test.installRoot)).toBe(false);
  });

  it("requires Git only for bundle acquisition", () => {
    const test = fixture();
    for (const name of ["sh", "uname", "awk", "mktemp", "node", "sleep", "tar"]) {
      const actual = execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
      symlinkSync(actual, join(test.fakeBin, name));
    }
    rmSync(join(test.fakeBin, "git"));
    test.env.PATH = test.fakeBin;
    const result = test.run(["--with", "example/tools"]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Git is required when using --with");
  });

  it.each(["directory", "symlink", "manual clone"])("preserves existing unmanaged %s", kind => {
    const test = fixture();
    const source = test.addRepository("example/tools");
    mkdirSync(test.pluginRoot, { recursive: true });
    const destination = join(test.pluginRoot, "tools");
    if (kind === "symlink") symlinkSync(source, destination);
    else if (kind === "manual clone") execFileSync(realGit, ["clone", "--quiet", source, destination]);
    else mkdirSync(destination);
    writeFileSync(join(destination, "keep"), "user data");
    const result = test.run(["--with", "example/tools"]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("will not be replaced");
    expect(readFileSync(join(destination, "keep"), "utf8")).toBe("user data");
    expect(readdirSync(test.pluginRoot)).toEqual(["tools"]);
  });

  it("preserves changed managed clones", () => {
    const test = fixture();
    test.addRepository("example/tools");
    const args = ["--with", "example/tools"];
    expect(test.run(args).status).toBe(0);
    writeFileSync(join(test.pluginRoot, "tools/user-notes"), "keep me");
    const result = test.run(args);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Managed plugin was changed");
    expect(readFileSync(join(test.pluginRoot, "tools/user-notes"), "utf8")).toBe("keep me");
  });

  it("rejects colliding repository basenames and reserved discovery directories", () => {
    const test = fixture();
    expect(test.run(["--with", "one/tools", "--with", "two/TOOLS"]).output).toContain("directory collision");
    expect(test.run(["--with", "one/com.promi"]).output).toContain("Reserved plugin directory");
    expect(test.gitCalls()).toEqual([]);
    test.expectNoPlugins();
  });

  it("installs a collection and refuses one without plugins or with two plugins of one name", () => {
    const test = fixture();
    const plugin = (name: string) => JSON.stringify({ $schema: schema, name });
    test.addRepository("example/empty", null, { "README.md": "No plugins here" });
    expect(test.run(["--with", "example/empty"]).output).toContain("No Agent Plugin found");
    test.addRepository("example/twins", null, { "a/plugin.json": plugin("same"), "b/plugin.json": plugin("same") });
    expect(test.run(["--with", "example/twins"]).output).toContain("are named same");
    test.addRepository("example/broken", null, { "a/plugin.json": plugin("fine"), "b/plugin.json": "{broken" });
    expect(test.run(["--with", "example/broken"]).status).not.toBe(0);
    test.expectNoPlugins();
    test.addRepository("example/collection", null, {
      "com.promi/collection.json": JSON.stringify({ displayName: "Example plugins" }),
      "first/plugin.json": plugin("first"),
      "second/plugin.json": plugin("second"),
      ".hidden/plugin.json": "{ignored",
    });
    const result = test.run(["--with", "example/collection"]);
    expect(result.status, result.output).toBe(0);
    expect(existsSync(join(test.pluginRoot, "collection", "first", "plugin.json"))).toBe(true);
  });

  it.each([
    {},
    { $schema: schema, name: "Invalid Name" },
    { $schema: schema, name: "valid", version: 7 },
    { $schema: schema, name: "valid", extensions: { "com.promi": { package: "../escape" } } },
    { $schema: schema, name: "valid", extensions: { "com.promi": { package: "./com.promi/../../escape" } } },
    { $schema: schema, name: "valid", unexpected: true },
    { $schema: schema, name: "valid", extensions: { "com.promi": { required: true } } },
    { $schema: schema, name: "valid", extensions: { "com.promi": { catalog: "./catalog.json" } } },
    { $schema: schema, name: "valid", extensions: { "com.promi": { apiVersion: 2 } } },
    { $schema: schema, name: "valid", extensions: { "com.promi": { mcp: { tools: { lifecycle: "invalid" } } } } },
  ])("rejects malformed manifests and unsafe paths without installing a partial batch", manifest => {
    const test = fixture();
    test.addRepository("one/valid");
    test.addRepository("two/invalid", manifest);
    const result = test.run(["--with", "one/valid", "--with", "two/invalid"]);
    expect(result.status).not.toBe(0);
    test.expectNoPlugins();
    expect(existsSync(test.installRoot)).toBe(false);
  });

  it("reports denied bundle access and retries cleanly", () => {
    const test = fixture();
    expect(test.run(["--with", "private/tools"]).output).toContain("Check gh authentication and repository access");
    test.expectNoPlugins();
    test.addRepository("private/tools");
    const result = test.run(["--with", "private/tools"]);
    expect(result.status, result.output).toBe(0);
  });

  it("checks transitive Git authentication using the declared transport without installing dependencies", () => {
    const test = fixture();
    // A collection: each child folder is a plugin, and each may name a Git package.
    const plugin = (name: string, source: unknown) =>
      JSON.stringify({ $schema: schema, name, extensions: { "com.promi": { package: source } } });
    test.addRepository("example/tools", null, {
      "com.promi/collection.json": JSON.stringify({ displayName: "Example plugins" }),
      "provider/plugin.json": plugin("provider", { source: "git:git@github.com:example/private-provider@0123456789abcdef" }),
      "other/plugin.json": plugin("other", "git:https://github.com/example/other.git@abcdef"),
    });
    test.env.PROMI_TEST_DEPENDENCY_DENIED = "1";
    const denied = test.run(["--with", "example/tools"]);
    expect(denied.status).not.toBe(0);
    expect(denied.output).toContain("gh login alone does not establish SSH access");
    test.expectNoPlugins();
    test.env.PROMI_TEST_DEPENDENCY_DENIED = "0";
    const result = test.run(["--with", "example/tools"]);
    expect(result.status, result.output).toBe(0);
    const checked = test.gitCalls().filter(args => args.includes("ls-remote")).map(args => args.at(-1));
    expect(checked).toContain("git@github.com:example/private-provider");
    expect(checked).toContain("https://github.com/example/other.git");
    expect(test.gitCalls().filter(args => args.includes("ls-remote")).every(args =>
      !args.some(arg => arg.includes("gh auth git-credential")))).toBe(true);
    expect(test.gitCalls().filter(args => args.includes("clone")).every(args =>
      args.includes("credential.helper=!gh auth git-credential"))).toBe(true);
  });

  it.each(["release", "checksum"])("cleans staged bundles on %s failure and preserves the existing installation", failure => {
    const test = fixture();
    test.addRepository("example/tools");
    mkdirSync(join(test.installRoot, "current"), { recursive: true });
    writeFileSync(join(test.installRoot, "current/keep"), "old installation");
    if (failure === "release") test.env.PROMI_TEST_RELEASE_STATUS = "1";
    else writeFileSync(`${test.archive}.sha256`, `${"0".repeat(64)}  ${test.env.PROMI_TEST_ASSET}\n`);
    const result = test.run(["--with", "example/tools"]);
    expect(result.status).not.toBe(0);
    expect(readFileSync(join(test.installRoot, "current/keep"), "utf8")).toBe("old installation");
    test.expectNoPlugins();
  });

  it("preserves a destination created while acquisition is running", () => {
    const test = fixture();
    test.addRepository("example/tools");
    test.env.PROMI_TEST_RACE_DEST = join(test.pluginRoot, "tools");
    const result = test.run(["--with", "example/tools"]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("destination appeared during installation");
    expect(readFileSync(join(test.pluginRoot, "tools/keep"), "utf8")).toBe("concurrent user data");
    expect(existsSync(join(test.installRoot, "current"))).toBe(false);
    expect(readdirSync(test.pluginRoot)).toEqual(["tools"]);
  });

  it("warns about discovery isolation without changing the requested destination", () => {
    const test = fixture();
    test.addRepository("example/tools");
    test.env.PROMI_PROFILE_HOME = join(test.root, "scratch-profile");
    const result = test.run(["--with", "example/tools"]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("PROMI_PLUGIN_DIRS may hide plugins");
    expect(existsSync(join(test.pluginRoot, "tools/plugin.json"))).toBe(true);
    expect(existsSync(test.env.PROMI_PROFILE_HOME)).toBe(false);
  });

  it("refuses a concurrent install without removing its lock", () => {
    const test = fixture();
    mkdirSync(join(test.pluginRoot, ".installer-lock"), { recursive: true });
    const result = test.run(["--with", "example/tools"]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Another plugin install may be running");
    expect(existsSync(join(test.pluginRoot, ".installer-lock"))).toBe(true);
  });

  it("rejects invalid JSON and symlinks escaping a package", () => {
    const test = fixture();
    test.addRepository("example/invalid", undefined, { "plugin.json": "{broken" });
    const invalid = test.run(["--with", "example/invalid"]);
    expect(invalid.status).not.toBe(0);
    test.expectNoPlugins();
    const source = test.addRepository("example/escape", null, { "com.promi/.keep": "" });
    const outside = join(test.root, "outside.json");
    writeFileSync(outside, JSON.stringify({ displayName: "Outside" }));
    symlinkSync(outside, join(source, "com.promi", "collection.json"));
    execFileSync(realGit, ["-C", source, "add", "."]);
    execFileSync(realGit, ["-C", source, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "Unsafe link"]);
    const escaped = test.run(["--with", "example/escape"]);
    expect(escaped.status).not.toBe(0);
    expect(escaped.output).toContain("contained regular JSON file");
    test.expectNoPlugins();
  });

  it("refuses a symlinked discovery root", () => {
    const test = fixture();
    mkdirSync(join(test.home, ".well-known"));
    const elsewhere = join(test.root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, test.pluginRoot);
    const result = test.run(["--with", "example/tools"]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("does not follow symlinked discovery directories");
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("keeps the replaced release and rolls back to it without a download", () => {
    const test = fixture();
    test.repackage("promi one", { VERSION: "2.0.0\n" });
    expect(test.run().status).toBe(0);
    test.repackage("promi two", { VERSION: "2.1.0\n" });
    const upgrade = test.run();
    expect(upgrade.status, upgrade.output).toBe(0);
    expect(upgrade.output).toContain("The replaced release (2.0.0) is kept; install.sh --rollback switches back to it.");
    expect(upgrade.output).not.toContain("over newer");
    const command = join(test.binRoot, "promi");
    expect(execFileSync(command, { encoding: "utf8" })).toBe("promi two\n");
    expect(execFileSync(join(test.installRoot, "previous/promi"), { encoding: "utf8" })).toBe("promi one\n");

    // Rolling back needs no GitHub access: make every download fail.
    test.env.PROMI_TEST_RELEASE_STATUS = "1";
    const back = test.run(["--rollback"]);
    expect(back.status, back.output).toBe(0);
    expect(back.output).toContain("Rolled back to Promi 2.0.0 (2.1.0 is kept as the previous release).");
    expect(execFileSync(command, { encoding: "utf8" })).toBe("promi one\n");
    expect(test.run(["--rollback"]).status).toBe(0);
    expect(execFileSync(command, { encoding: "utf8" })).toBe("promi two\n");
    expect(readdirSync(test.installRoot).sort()).toEqual(["current", "previous"]);
  });

  it("refuses to roll back without a previous release or together with plugins", () => {
    const test = fixture();
    const nothing = test.run(["--rollback"]);
    expect(nothing.status).not.toBe(0);
    expect(nothing.output).toContain("There is no previous Promi release to roll back to");
    expect(test.run(["--rollback", "--with", "example/tools"]).output).toContain("--rollback cannot be combined with --with.");
  });

  it("refuses a package built for another computer before replacing the current release", () => {
    const test = fixture();
    test.repackage("promi good", { VERSION: "2.0.0\n" });
    expect(test.run().status).toBe(0);
    test.repackage("promi wrong", { VERSION: "2.1.0\n", "RELEASE.json": JSON.stringify({ schema: 1, platform: "win32", architecture: "ia32" }) });
    const refused = test.run();
    expect(refused.status).not.toBe(0);
    expect(refused.output).toContain("The release package identity is invalid; nothing was changed.");
    expect(execFileSync(join(test.binRoot, "promi"), { encoding: "utf8" })).toBe("promi good\n");
    expect(existsSync(join(test.installRoot, "previous"))).toBe(false);

    // The matching identity installs.
    test.repackage("promi right", { VERSION: "2.1.0\n" });
    expect(test.run().status).toBe(0);
    expect(execFileSync(join(test.binRoot, "promi"), { encoding: "utf8" })).toBe("promi right\n");
  });

  it("refuses to upgrade or roll back while Promi runs from the install directory", () => {
    const test = fixture();
    test.repackage("promi one", { VERSION: "2.0.0\n" });
    expect(test.run().status).toBe(0);
    test.repackage("promi two", { VERSION: "2.1.0\n" });
    expect(test.run().status).toBe(0);
    const current = join(test.installRoot, "current");
    executable(join(current, "serve"), "#!/bin/sh\nsleep 30\n");
    // The running process's command line names a file inside the installed release.
    const running = spawn("sh", [join(current, "serve")], { stdio: "ignore" });
    try {
      test.repackage("promi three", { VERSION: "2.2.0\n" });
      for (const args of [[], ["--rollback"]]) {
        const refused = test.run(args);
        expect(refused.status).not.toBe(0);
        expect(refused.output).toContain(`Promi is running from ${current}. Stop Promi first (promi stop`);
        expect(execFileSync(join(test.binRoot, "promi"), { encoding: "utf8" })).toBe("promi two\n");
        expect(execFileSync(join(test.installRoot, "previous/promi"), { encoding: "utf8" })).toBe("promi one\n");
      }
      // promi upgrade names its own process, which runs from the release it replaces.
      const upgraded = spawnSync("sh", [installer, "--authenticated"], { encoding: "utf8", timeout: 20_000, env: { ...test.env, PROMI_UPGRADE_PID: String(running.pid) } });
      expect(upgraded.status, upgraded.stdout + upgraded.stderr).toBe(0);
      expect(upgraded.stdout).not.toContain("Next:");
      expect(execFileSync(join(test.binRoot, "promi"), { encoding: "utf8" })).toBe("promi three\n");
    } finally {
      running.kill("SIGKILL");
    }
  });

  it("warns before installing an older release over a newer one", () => {
    const test = fixture();
    test.repackage("promi new", { VERSION: "2.3.0\n" });
    expect(test.run().status).toBe(0);
    test.repackage("promi old", { VERSION: "2.2.9\n" });
    const downgrade = test.run();
    expect(downgrade.status, downgrade.output).toBe(0);
    expect(downgrade.output).toContain("Installing 2.2.9 over newer 2.3.0. Profile files the newer Promi wrote may be refused");
  });

  it("unpacks on the install disk by default, honours an explicit TMPDIR, and leaves no working folder", () => {
    const test = fixture();
    const recorded = join(test.root, "download-dir");
    test.env.PROMI_TEST_DOWNLOAD_DIR_FILE = recorded;
    delete test.env.TMPDIR;
    expect(test.run().status).toBe(0);
    expect(readFileSync(recorded, "utf8").trim().startsWith(join(test.installRoot, ".promi-install."))).toBe(true);
    expect(readdirSync(test.installRoot)).toEqual(["current"]);

    const explicit = join(test.root, "roomy-tmp");
    mkdirSync(explicit);
    test.env.TMPDIR = explicit;
    expect(test.run().status).toBe(0);
    expect(readFileSync(recorded, "utf8").trim().startsWith(join(explicit, ".promi-install."))).toBe(true);
    expect(readdirSync(explicit)).toEqual([]);
    expect(readdirSync(test.installRoot).toSorted()).toEqual(["current", "previous"]);
  });

  it("refuses before downloading when the disk is short of space or files, leaving nothing behind", () => {
    const test = fixture();
    const recorded = join(test.root, "download-dir");
    test.env.PROMI_TEST_DOWNLOAD_DIR_FILE = recorded;
    delete test.env.TMPDIR;
    executable(join(test.fakeBin, "df"), `#!/bin/sh
case "$1" in
  -Pi) printf 'Filesystem Inodes IUsed IFree IUse%% Mounted on\nfake 100000 1000 %s 1%% /\n' "\${PROMI_TEST_FREE_FILES:-90000}" ;;
  *) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfake 9999999 1 %s 1%% /\n' "\${PROMI_TEST_FREE_KIB:-9999999}" ;;
esac
`);
    test.env.PROMI_TEST_FREE_KIB = String(200 * 1024);
    const short = test.run();
    expect(short.status).toBe(1);
    expect(short.output).toContain("Promi needs about 600 MB free in");
    expect(short.output).toContain("only 200 MB is free");
    expect(existsSync(recorded)).toBe(false);
    expect(existsSync(test.installRoot)).toBe(false);

    test.env.PROMI_TEST_FREE_KIB = String(9_999_999);
    test.env.PROMI_TEST_FREE_FILES = "500";
    const few = test.run();
    expect(few.status).toBe(1);
    expect(few.output).toContain("Promi unpacks about 29,000 files");
    expect(existsSync(recorded)).toBe(false);

    // A filesystem that doesn't count inodes (btrfs reports 0) is not a reason to refuse.
    test.env.PROMI_TEST_FREE_FILES = "0";
    executable(join(test.fakeBin, "df"), `#!/bin/sh
case "$1" in
  -Pi) printf 'Filesystem Inodes IUsed IFree IUse%% Mounted on\nfake 0 0 0 - /\n' ;;
  *) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfake 9999999 1 9999999 1%% /\n' ;;
esac
`);
    const uncounted = test.run();
    expect(uncounted.status, uncounted.output).toBe(0);
  });

  it("explains running out of space while unpacking and keeps the current release", () => {
    const test = fixture();
    test.repackage("promi one");
    expect(test.run().status).toBe(0);
    const realTar = execFileSync("sh", ["-c", "command -v tar"], { encoding: "utf8" }).trim();
    executable(join(test.fakeBin, "tar"), `#!/bin/sh
if [ "$1" = "-xzf" ]; then
  i=0; while [ "$i" -lt 50 ]; do echo "tar: promi/file$i: Cannot mkdir: No space left on device" >&2; i=$((i + 1)); done
  exit 2
fi
exec ${JSON.stringify(realTar)} "$@"
`);
    test.repackage("promi two");
    const result = test.run();
    expect(result.status).toBe(1);
    expect(result.output).toContain("Ran out of disk space unpacking Promi");
    expect(result.output.split("No space left on device").length - 1).toBeLessThanOrEqual(3);
    expect(execFileSync(join(test.binRoot, "promi"), { encoding: "utf8" })).toBe("promi one\n");
    expect(readdirSync(test.installRoot)).toEqual(["current"]);
  });
});

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});
