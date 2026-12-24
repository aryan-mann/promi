import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

// Plain-Node packaging code has no TypeScript declaration; exercise its runtime contract.
// @ts-expect-error No declaration file for repository packaging helpers.
import { assertPortableTree, assertReleaseIdentity, assertRendererAssets, copyAsset, copyLicenseAssets, licenseAssets, rebaseAbsoluteLinks, releaseIdentity, requireAsset, requiredAssets, verifyArchive, verifyBundle } from "../../../scripts/package-cli-assembly.mjs";
// @ts-expect-error No declaration file for repository release helpers.
import { verifyArchiveIdentity } from "../../../scripts/release.mjs";

// @ts-expect-error No declaration file for repository legal helpers.
import { verifyDependencyNotices, verifyNotices } from "../../../scripts/third-party-notices.mjs";
// @ts-expect-error No declaration file for Electron packaging hooks.
import { afterPack, verifyElectronLegalResources, verifyElectronRuntimeResources } from "../../../apps/desktop/scripts/package-legal.mjs";

const roots: string[] = [];
function temporaryRoot() {
  const root = mkdtempSync(join(tmpdir(), "promi-package-test-"));
  roots.push(root);
  return root;
}
function file(path: string, contents = "required asset\n") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Resolve the public ASAR API from its existing Electron-toolchain owner.
// Synthetic archive bytes only: no Electron process or application entry runs.
const asar = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url))("@electron/asar") as {
  createPackage(source: string, destination: string): Promise<unknown>;
  listPackage(archive: string): string[];
  extractFile(archive: string, path: string): Buffer;
};
async function electronArchive(resources: string, extraManifests: Record<string, string> = {}) {
  // Keep source outside Resources so the loose-tree guard cannot mask archive failures.
  const source = join(temporaryRoot(), "app");
  file(join(source, "package.json"), JSON.stringify({ name: "synthetic-native-app", version: "1.0.0" }));
  file(join(source, "node_modules/@promi/runtime/package.json"), JSON.stringify({ name: "@promi/runtime", version: "1.0.1" }));
  for (const [path, name] of Object.entries(extraManifests)) {
    file(join(source, path), JSON.stringify({ name, version: "1.0.0" }));
  }
  mkdirSync(resources, { recursive: true });
  const archive = join(resources, "app.asar");
  // ASAR 3.4.1 resolves with its actual writable after calling end(), before
  // the bytes necessarily finish. Await that genuine stream when returned;
  // newer void-returning completion contracts still verify physical bytes below.
  const writing = await asar.createPackage(source, archive);
  if (writing instanceof Writable) await finished(writing);
  expect(asar.listPackage(archive)).toContain("/package.json");
  expect(JSON.parse(asar.extractFile(archive, "package.json").toString("utf8")).name).toBe("synthetic-native-app");
}

function legalFixture(root: string) {
  for (const asset of licenseAssets) file(join(root, asset), `${asset}: attribution and terms\n`);
  const text = "Upstream copyright and permission text\n";
  const sha256 = createHash("sha256").update(text).digest("hex");
  const notice = { file: `texts/${sha256}.txt`, sha256, source: { kind: "fixture" } };
  file(join(root, "THIRD_PARTY_NOTICES", notice.file), text);
  const manifest = { schema: 1, components: [{ name: "example", version: "1.0.0", notices: [notice] }] };
  file(join(root, "THIRD_PARTY_NOTICES/manifest.json"), JSON.stringify(manifest));
  return { manifest, notice };
}


describe("third-party notice gates", () => {
  it("rejects omitted or modified legal text and refuses unresolved coverage", () => {
    const root = temporaryRoot();
    const { manifest, notice } = legalFixture(root);
    expect(verifyNotices(root).unresolved).toEqual([]);
    const path = join(root, "THIRD_PARTY_NOTICES", notice.file);
    const original = readFileSync(path);
    rmSync(path);
    expect(() => copyLicenseAssets(root, join(root, "output"))).toThrow(/Missing required legal asset/);
    file(path, "changed copyright text");
    expect(() => verifyNotices(root)).toThrow(/hash mismatch/);
    writeFileSync(path, original);
    manifest.components[0]!.notices = [];
    file(join(root, "THIRD_PARTY_NOTICES/manifest.json"), JSON.stringify(manifest));
    expect(verifyNotices(root, { integrityOnly: true }).unresolved).toEqual(["example@1.0.0"]);
    expect(() => copyLicenseAssets(root, join(root, "output"))).toThrow(/packaging blocked/);
  });

  it("checks exact deployed versions, including pnpm-store transitive dependencies", () => {
    const root = temporaryRoot();
    legalFixture(root);
    file(join(root, "node_modules/example/package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
    expect(() => verifyDependencyNotices(root, ["node_modules"])).not.toThrow();
    const transitive = join(root, "node_modules/.pnpm/example@2.0.0/node_modules/example/package.json");
    file(transitive, JSON.stringify({ name: "example", version: "2.0.0" }));
    expect(() => verifyDependencyNotices(root, ["node_modules"])).toThrow(/example@2.0.0/);
    file(transitive, JSON.stringify({ name: "example", version: "1.0.0" }));
    expect(() => verifyDependencyNotices(root, ["node_modules"])).not.toThrow();
    file(join(root, "node_modules/@scope/native/package.json"), JSON.stringify({ name: "@scope/native", version: "3.0.0" }));
    expect(() => verifyDependencyNotices(root, ["node_modules"])).toThrow(/@scope\/native@3.0.0/);
  });

  it("rejects escaping text symlinks and malformed notice paths", () => {
    const root = temporaryRoot();
    const source = join(root, "source");
    const { manifest, notice } = legalFixture(source);
    const path = join(source, "THIRD_PARTY_NOTICES", notice.file);
    const outside = join(root, "outside.txt");
    renameSync(path, outside);
    symlinkSync(outside, path);
    expect(() => verifyNotices(source)).toThrow(/escapes its root/);
    manifest.components[0]!.notices[0]!.file = "../outside.txt";
    file(join(source, "THIRD_PARTY_NOTICES/manifest.json"), JSON.stringify(manifest));
    expect(() => verifyNotices(source)).toThrow(/Invalid notice reference/);
  });

  it("requires renewed source review after lockfile or patch changes", () => {
    const root = temporaryRoot();
    const { manifest } = legalFixture(root);
    const hash = (text: string) => createHash("sha256").update(text).digest("hex");
    file(join(root, "pnpm-lock.yaml"), "locked");
    file(join(root, "patches/example.patch"), "patch");
    file(join(root, "THIRD_PARTY_NOTICES/manifest.json"), JSON.stringify({
      ...manifest, lockfileSha256: hash("locked"), patches: [{ file: "patches/example.patch", sha256: hash("patch") }],
    }));
    expect(() => verifyNotices(root, { source: true })).not.toThrow();
    file(join(root, "pnpm-lock.yaml"), "new dependency");
    expect(() => verifyNotices(root, { source: true })).toThrow(/review is stale/);
    file(join(root, "pnpm-lock.yaml"), "locked");
    file(join(root, "patches/example.patch"), "new patch");
    expect(() => verifyNotices(root, { source: true })).toThrow(/Patch provenance is stale/);
  });

  it.each(["darwin", "linux", "win32"])("checks actual %s Electron resources, including Chromium notices", async (platform) => {
    const root = temporaryRoot();
    const resources = platform === "darwin" ? join(root, "Promi.app/Contents/Resources") : join(root, "resources");
    legalFixture(resources);
    const modules = join(root, "core-deploy/node_modules");
    file(join(modules, ".pnpm/example/package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
    symlinkSync(".pnpm/example", join(modules, "example"));
    for (const name of ["index.mjs", "index.mjs.map", "index.d.mts", "runtime.ts"]) {
      file(join(modules, ".pnpm/example", name));
    }
    const vendor = ".pnpm/example/node_modules/@anthropic-ai/sandbox-runtime/vendor";
    file(join(modules, vendor, "srt-win/example.exe"));
    file(join(modules, vendor, "seccomp/example"));
    const context = { appOutDir: root, electronPlatformName: platform, packager: { projectDir: root, appInfo: { productFilename: "Promi" } } };
    expect(() => verifyElectronLegalResources(resources)).toThrow(/third-party-electron\/LICENSE/);
    file(join(resources, "third-party-electron/LICENSE"));
    expect(() => verifyElectronLegalResources(resources)).toThrow(/LICENSES.chromium.html/);
    file(join(resources, "third-party-electron/LICENSES.chromium.html"));
    for (const name of requiredAssets.filter((p: string) => p.startsWith("packages/core/dist/"))) {
      file(join(resources, name.slice("packages/".length)));
    }
    await electronArchive(resources);
    expect(() => afterPack(context)).not.toThrow();
    const packaged = join(resources, "core/node_modules");
    expect(readlinkSync(join(packaged, "example"))).toBe(".pnpm/example");
    expect(existsSync(join(packaged, "example/index.mjs"))).toBe(true);
    expect(existsSync(join(packaged, "example/runtime.ts"))).toBe(true);
    expect(existsSync(join(packaged, "example/index.mjs.map"))).toBe(false);
    expect(existsSync(join(packaged, "example/index.d.mts"))).toBe(false);
    expect(existsSync(join(packaged, vendor, "srt-win/example.exe"))).toBe(platform === "win32");
    expect(existsSync(join(packaged, vendor, "seccomp/example"))).toBe(platform === "linux");
    file(join(resources, "third-party-electron/LICENSES.chromium.html"), "");
    expect(() => verifyElectronLegalResources(resources)).toThrow(/empty/);
  });

  it("keeps Electron's configured copy rules and hooks connected to legal checks", () => {
    const config = JSON.parse(readFileSync(new URL("../../../apps/desktop/package.json", import.meta.url), "utf8")).build;
    expect(config.beforePack).toBe("./scripts/package-legal.mjs");
    expect(config.afterPack).toBe("./scripts/package-legal.mjs");
    expect(config.extraResources).toEqual(expect.arrayContaining([
      { from: "core-deploy", to: "core", filter: ["dist/**/*", "!dist/**/*.map", "package.json"] },
      { from: "../../THIRD_PARTY_NOTICES", to: "THIRD_PARTY_NOTICES" },
      { from: "node_modules/electron/dist", to: "third-party-electron", filter: ["LICENSE", "LICENSES.chromium.html"] },
    ]));
  });
});

describe("release identity", () => {
  const git = (root: string, ...arguments_: string[]) => execFileSync("git", ["-C", root, ...arguments_], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
  }).trim();
  function checkout() {
    const root = temporaryRoot();
    const repository = join(root, "source");
    file(join(repository, "package.json"), JSON.stringify({ version: "2.0.0", engines: { node: ">=22.19.0" } }));
    file(join(repository, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const bundle = join(root, "bundle");
    file(join(bundle, "VERSION"), "2.0.0\n");
    file(join(bundle, "packages/core/node_modules/@promi/runtime/package.json"), JSON.stringify({ name: "@promi/runtime", version: "1.0.1", dependencies: { "@earendil-works/pi-durable": "1.5.0" } }));
    return { root, repository, bundle };
  }
  const write = (bundle: string, identity: unknown) => file(join(bundle, "RELEASE.json"), JSON.stringify(identity));

  it("records the checkout's commit, cleanliness, lockfile hash and Pi version", () => {
    const { repository, bundle } = checkout();
    git(repository, "init", "-q");
    git(repository, "add", ".");
    git(repository, "commit", "-qm", "source");
    const identity = releaseIdentity({ repositoryRoot: repository, bundleRoot: bundle, env: {}, platform: "linux", architecture: "x64" });
    expect(identity).toEqual({
      schema: 1, version: "2.0.0", sourceCommit: git(repository, "rev-parse", "HEAD"), sourceDirty: false,
      lockfileSha256: expect.stringMatching(/^[0-9a-f]{64}$/), nativeRuntime: "1.0.1", nativeSdk: "1.5.0", node: ">=22.19.0",
      platform: "linux", architecture: "x64",
    });
    file(join(repository, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\nchanged: true\n");
    const changed = releaseIdentity({ repositoryRoot: repository, bundleRoot: bundle, env: {}, platform: "linux", architecture: "x64" });
    expect(changed.sourceDirty).toBe(true);
    expect(changed.lockfileSha256).not.toBe(identity.lockfileSha256);
    const declared = "a".repeat(40);
    expect(releaseIdentity({ repositoryRoot: repository, bundleRoot: bundle, env: { PROMI_RELEASE_SOURCE_COMMIT: declared }, platform: "linux", architecture: "x64" }).sourceCommit).toBe(declared);
    expect(() => releaseIdentity({ repositoryRoot: repository, bundleRoot: bundle, env: { PROMI_RELEASE_SOURCE_COMMIT: "main" }, platform: "linux", architecture: "x64" }))
      .toThrow(/not a full commit id/);
  });

  it("never borrows the commit of an enclosing repository", () => {
    const { root, repository, bundle } = checkout();
    git(root, "init", "-q");
    expect(releaseIdentity({ repositoryRoot: repository, bundleRoot: bundle, env: {}, platform: "linux", architecture: "x64" }))
      .toMatchObject({ sourceCommit: null, sourceDirty: null });
  });

  it("refuses missing, inconsistent or unexpected identities", () => {
    const { repository, bundle } = checkout();
    expect(() => assertReleaseIdentity(bundle)).toThrow(/RELEASE.json is missing/);
    const identity = releaseIdentity({ repositoryRoot: repository, bundleRoot: bundle, env: { PROMI_RELEASE_SOURCE_COMMIT: "b".repeat(40) }, platform: "linux", architecture: "x64" });
    write(bundle, { ...identity, version: "1.9.0" });
    expect(() => assertReleaseIdentity(bundle)).toThrow(/names version 1.9.0, but VERSION is 2.0.0/);
    write(bundle, { ...identity, lockfileSha256: "short" });
    expect(() => assertReleaseIdentity(bundle)).toThrow(/invalid lockfile hash/);
    write(bundle, identity);
    expect(assertReleaseIdentity(bundle, { sourceCommit: "b".repeat(40), sourceDirty: null })).toEqual(identity);
    expect(() => assertReleaseIdentity(bundle, { sourceCommit: "c".repeat(40) })).toThrow(/records sourceCommit "b{40}", expected "c{40}"/);
  });

  it("lets a release refuse an archive built from another source revision", () => {
    const { root, repository, bundle } = checkout();
    const identity = releaseIdentity({ repositoryRoot: repository, bundleRoot: bundle, env: { PROMI_RELEASE_SOURCE_COMMIT: "d".repeat(40) }, platform: "linux", architecture: "x64" });
    const archiveRoot = join(root, "archive");
    write(join(archiveRoot, "promi"), identity);
    file(join(archiveRoot, "promi/VERSION"), "2.0.0\n");
    const archivePath = join(root, "promi.tar.gz");
    execFileSync("tar", ["-czf", archivePath, "-C", archiveRoot, "promi"]);
    expect(verifyArchiveIdentity(archivePath, { sourceCommit: "d".repeat(40), lockfileSha256: identity.lockfileSha256 })).toEqual(identity);
    expect(() => verifyArchiveIdentity(archivePath, { sourceCommit: "e".repeat(40) })).toThrow(/records sourceCommit/);
    expect(() => verifyArchiveIdentity(archivePath, { lockfileSha256: "f".repeat(64) })).toThrow(/records lockfileSha256/);
  });
});

// Explicit opt-in consumes a REAL package archive. Ordinary unit runs never build/deploy,
// use a fake package graph, or import an entry that can start application servers.
const archive = process.env.PROMI_PACKAGE_ARCHIVE;
describe.runIf(Boolean(archive))("compiled CLI archive (no application launch)", () => {
  let extractionRoot: string;
  let bundle: string;
  beforeAll(() => {
    extractionRoot = mkdtempSync(join(tmpdir(), "promi-package-archive-test-"));
    bundle = join(extractionRoot, "promi");
    execFileSync("tar", ["-xzf", resolve(archive!), "-C", extractionRoot]);
  });
  afterAll(() => rmSync(extractionRoot, { recursive: true, force: true }));

  function withoutAsset(asset: string, assertion: () => void) {
    const path = join(bundle, asset);
    const removed = join(extractionRoot, "removed-asset");
    renameSync(path, removed);
    try { assertion(); } finally { renameSync(removed, path); }
  }

  it("loads the deployed Vite API/native graph and compiled helpers from extracted bytes, without evaluating app entries", () => {
    const result = verifyArchive(archive);
    expect(result.applicationEntriesEvaluated).toBe(false);
    expect(result.vite).toMatch(/^node_modules\//);
    expect(result.importedHelpers).toContain("development-profile");
    expect(result.checkedApplicationModules).toContain("apps/desktop/scripts/dev-browser.mjs");
    expect(result.checkedApplicationModules).toContain("packages/core/dist/serve.mjs");
    expect(result.checkedApplicationModules).toContain("packages/core/dist/native-electron.mjs");
    expect(existsSync(join(bundle, "plugins"))).toBe(false);
    expect(existsSync(join(bundle, "packages/config/src/constants.ts"))).toBe(false);
  }, 60_000);

  it.each([
    "LICENSE",
    "NOTICE",
    "THIRD_PARTY_NOTICES/README.md",
    "THIRD_PARTY_NOTICES/manifest.json",
    "THIRD_PARTY_NOTICES/SPEECH.md",
    "apps/desktop/scripts/development-profile.mjs",
    "apps/desktop/scripts/private-credentials-wire.mjs",
    "apps/desktop/scripts/computer-wire.mjs",
    "apps/desktop/out/renderer/index.html",
    "packages/core/dist/bash-worker.mjs",
    "packages/core/dist/crypto-worker.mjs",
    "packages/core/dist/age-operations.mjs",
    "packages/core/dist/product-docs/dev/start.md",
  ])("rejects extracted archives missing %s", (asset) => {
    withoutAsset(asset, () => expect(() => verifyBundle(bundle)).toThrow(/Missing required package asset/));
  });

  it("fails if Vite is omitted instead of resolving against the repository", () => {
    withoutAsset("node_modules/vite", () => {
      expect(() => verifyBundle(bundle)).toThrow(/vite|Broken package link/);
    });
  }, 60_000);

  it("fails if an archive dependency link escapes extraction", () => {
    withoutAsset("node_modules/vite", () => {
      const link = join(bundle, "node_modules/vite");
      const outside = join(extractionRoot, "external-vite");
      file(join(outside, "package.json"), "{}\n");
      symlinkSync(relative(dirname(link), outside), link);
      try { expect(() => verifyBundle(bundle)).toThrow(/escapes bundle/); }
      finally { rmSync(link); }
    });
  });

  it("fails for a newly introduced missing transitive launcher import", () => {
    const helper = join(bundle, "apps/desktop/scripts/development-profile.mjs");
    const original = readFileSync(helper);
    writeFileSync(helper, `${original.toString()}\nimport './omitted-helper.mjs';\n`);
    try { expect(() => verifyBundle(bundle)).toThrow(/omitted-helper|Missing package import/); }
    finally { writeFileSync(helper, original); }
  }, 60_000);

  it("fails if the launcher graph regresses to a source-only TypeScript dependency", () => {
    const helper = join(bundle, "apps/desktop/scripts/development-profile.mjs");
    const source = join(bundle, "apps/desktop/scripts/source-only.ts");
    const original = readFileSync(helper);
    file(source, "export const sourceOnly: string = 'no compiler in the archive';\n");
    writeFileSync(helper, `${original.toString()}\nimport './source-only.ts';\n`);
    try { expect(() => verifyBundle(bundle)).toThrow(/non-JavaScript module|source-only/); }
    finally { writeFileSync(helper, original); rmSync(source); }
  }, 60_000);

  it("runs password recovery through the extracted production vault worker without a checkout fallback", () => {
    const home = join(extractionRoot, "crypto-home");
    mkdirSync(home);
    const result = execFileSync(process.execPath, [
      fileURLToPath(new URL("./fixtures/vault-archive-worker.mjs", import.meta.url)), bundle,
    ], {
      encoding: "utf8", timeout: 45_000, maxBuffer: 8192,
      env: { HOME: home, TMPDIR: tmpdir(), PATH: process.env.PATH, LANG: "C" },
    });
    expect(JSON.parse(result)).toEqual({
      identityRoundtrip: true, productionPasswordRecovery: true, wrongPasswordRejected: true,
      workerUsableAfterRejection: true, applicationStarted: false,
    });
  }, 60_000);

  it("records which source revision and dependency lock produced the archive", () => {
    const identity = assertReleaseIdentity(bundle);
    const runtime = JSON.parse(readFileSync(new URL("../../runtime/package.json", import.meta.url), "utf8"));
    expect(identity).toMatchObject({ schema: 1, nativeRuntime: runtime.version, nativeSdk: runtime.dependencies["@earendil-works/pi-durable"], platform: process.platform, architecture: process.arch });
    expect(identity).not.toHaveProperty("piCodingAgent");
    expect(identity.lockfileSha256).toMatch(/^[0-9a-f]{64}$/);
    withoutAsset("RELEASE.json", () => expect(() => verifyBundle(bundle)).toThrow(/Missing required package asset: RELEASE.json/));
  });

  it("requires an executable packaged launcher", () => {
    const launcher = join(bundle, "promi");
    chmodSync(launcher, 0o644);
    try { expect(() => verifyBundle(bundle)).toThrow(/not executable/); }
    finally { chmodSync(launcher, 0o755); }
  });
});
