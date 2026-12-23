import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { nativeDistributionAssets } from "../../scripts/native-distribution-assets.mjs";

import { openSlots } from "../../scripts/lifecycle-slots.mjs";
import type { SlotDescriptor, SlotsManager, SnapshotBuildRequest } from "../../scripts/lifecycle-slots.mjs";
import { compatibleRollback } from "../../scripts/lifecycle-supervisor.mjs";
// @ts-expect-error No declaration file for the plain-Node production sealing helper.
import { sealNativeSnapshot } from "../../../../scripts/seal-native-snapshot.mjs";

// Storage workflow unit tests: real scratch filesystem, substituted compiler only.
// These do NOT establish that Vite, the core, or a browser starts successfully.
const roots: string[] = [];
const managers: SlotsManager[] = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    try { await manager.close(); } catch { /* Already closed by a restart test. */ }
  }
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function write(path: string, text = "fixture") {
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, text);
}

async function compiled({ snapshotRoot, signal, onLog }: SnapshotBuildRequest) {
  signal?.throwIfAborted();
  onLog?.("fixture compiler\n");
  const source = await fs.readFile(join(snapshotRoot, "packages/core/src/serve.ts"), "utf8");
  await write(join(snapshotRoot, "packages/core/dist/serve.mjs"), source);
  for (const name of [
    ...nativeDistributionAssets,
    "prepare-native-profile.mjs", "bash-worker.mjs", "database-restore.mjs", "client.mjs",
    ...["plugin.json", "README.md", "com.promi/ui/board.html", "skills/kanban-todo/SKILL.md"]
      .map((name) => `built-in-plugins/todo-board/${name}`),
    "product-docs/start.md", "product-docs/dev/start.md",
  ]) await write(join(snapshotRoot, "packages/core/dist", name));
  await write(join(snapshotRoot, "apps/desktop/out/renderer/index.html"), "<html>fixture</html>");
}

async function fixture(runBuild: (request: SnapshotBuildRequest) => Promise<void> = compiled) {
  const root = await fs.mkdtemp(join(tmpdir(), "promi-slots-unit-"));
  roots.push(root);
  const repository = join(root, "repository");
  const slotsRoot = join(root, "slots");
  await write(join(repository, "package.json"), '{"name":"fixture","private":true}');
  await write(join(repository, "pnpm-lock.yaml"), "fixture lock v1");
  await write(join(repository, "packages/core/package.json"), '{"name":"@promi/core"}');
  await write(join(repository, "packages/core/src/serve.ts"), "export const version = 1;");
  await write(join(repository, "packages/config/package.json"), '{"name":"@promi/config"}');
  await write(join(repository, "packages/config/src/index.ts"), "export const config = 1;");
  await write(join(repository, "apps/desktop/src/renderer/index.html"), "source renderer");
  await write(join(repository, "node_modules/external/package.json"), '{"name":"external","version":"1"}');
  await write(join(repository, "node_modules/external/index.js"), "export const dep = 1;");
  await fs.mkdir(join(repository, "packages/core/node_modules/@promi"), { recursive: true });
  await fs.symlink(join(repository, "packages/config"), join(repository, "packages/core/node_modules/@promi/config"), "junction");
  const manager = await openSlots(slotsRoot, repository, { runBuild });
  managers.push(manager);
  return { root, repository, slotsRoot, manager };
}

const taskState = ".pnpm-task-run-state-v1";
const moduleRoots = ["node_modules", "packages/core/node_modules"];
const snapshotOf = (generation: SlotDescriptor) => dirname(dirname(dirname(dirname(generation.coreEntry))));
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

it("reuses saved metadata across runtime changes and rebuilds without inspecting old source or output", async () => {
  const { slotsRoot, repository, manager } = await fixture();
  const generation = await manager.buildCandidate();
  await manager.publish(generation);
  await manager.close();
  const path = join(slotsRoot, generation.slot, "generation.json");
  const mismatched = { ...generation, dependenciesFingerprint: "0".repeat(64) };
  await write(path, JSON.stringify(mismatched));
  await fs.rm(join(snapshotOf(generation), "packages/core/src"), { recursive: true });
  await fs.rm(generation.coreEntry);
  const reopened = await reopen(slotsRoot, repository);
  expect(await reopened.current()).toEqual(mismatched);
  const candidate = await reopened.buildCandidate();
  await reopened.publish(candidate);
  expect((await reopened.current())?.id).toBe(candidate.id);
});

it("repairs corrupt standby metadata without dropping the validated current generation", async () => {
  const { slotsRoot, repository, manager } = await fixture();
  const old = await manager.buildCandidate();
  await manager.publish(old);
  const current = await manager.buildCandidate();
  await manager.publish(current);
  await manager.close();
  await write(join(slotsRoot, old.slot, "generation.json"), "malformed standby descriptor");
  await expect(openSlots(slotsRoot, repository, { runBuild: compiled })).rejects.toThrow();
  const repaired = await openSlots(slotsRoot, repository, { repairStandby: true, runBuild: compiled });
  managers.push(repaired);
  expect(await repaired.current()).toEqual(current);
  expect(await repaired.standby()).toBeNull();
  const candidate = await repaired.buildCandidate();
  await repaired.publish(candidate);
  expect(await repaired.current()).toEqual(candidate);
  expect(await repaired.standby()).toEqual(current);
});

// Construct persisted policies 1-4 independently of the current selector.
// These small literal inventories reproduce old dependency/compatibility formats;
// policy 4 uses private-slot declaration identity, not the policy-5 seal domain.
// Preserve historical metadata and package bytes across reopen and conversion.
async function legacyFixture(version: 1 | 2 | 3 | 4 = 1) {
  const fixtureState = await fixture();
  const { manager, slotsRoot } = fixtureState;
  const generation = await manager.buildCandidate();
  await manager.publish(generation);
  await manager.close();
  const snapshot = snapshotOf(generation);
  // Give the persisted artifact its own dependency-shaped package bytes.
  for (const modules of moduleRoots) {
    await fs.rm(join(snapshot, modules), { recursive: true, force: true });
    await fs.cp(join(fixtureState.repository, modules), join(snapshot, modules), { recursive: true, verbatimSymlinks: true });
  }
  const workspaceLink = join(snapshot, "packages/core/node_modules/@promi/config");
  await fs.unlink(workspaceLink);
  await fs.symlink(join(snapshot, "packages/config"), workspaceLink, "junction");
  for (const modules of moduleRoots) {
    await write(join(snapshot, modules, taskState, "latest.json"), "legacy run");
    await write(join(snapshot, modules, taskState, "old.finished"), "");
  }
  type Entry = [string, string] | [string, string, number | string];
  async function fileEntry(path: string): Promise<Entry> {
    return [path, sha256(await fs.readFile(join(snapshot, path))), (await fs.stat(join(snapshot, path))).mode & 0o777];
  }
  // Literal fixture inventory, not the production dependency walker.
  const dependencyEntries: Entry[] = [
    ...["node_modules", "node_modules/external", "packages/core/node_modules", "packages/core/node_modules/@promi",
      ...moduleRoots.map((modules) => `${modules}/${taskState}`)].map((path): Entry => [path.split("/").join(sep), "directory"]),
    [join("packages/core/node_modules/@promi/config"), "link", join("packages/config")],
  ];
  for (const path of ["node_modules/external/package.json", "node_modules/external/index.js",
    ...moduleRoots.flatMap((modules) => [`${modules}/${taskState}/latest.json`, `${modules}/${taskState}/old.finished`])]) {
    dependencyEntries.push(await fileEntry(join(path)));
  }
  dependencyEntries.sort((a, b) => a[0].localeCompare(b[0]));
  const sourceFiles = ["package.json", "pnpm-lock.yaml", "packages/core/package.json", "packages/core/src/serve.ts",
    "packages/config/package.json", "packages/config/src/index.ts", "apps/desktop/src/renderer/index.html"];
  const source: Entry[] = [
    ...["", "apps", "apps/desktop", "apps/desktop/src", "apps/desktop/src/renderer", "packages", "packages/config",
      "packages/config/src", "packages/core", "packages/core/src"].map((path): Entry => [path.split("/").join(sep), "directory"]),
    ...await Promise.all(sourceFiles.map((path) => fileEntry(join(path)))),
  ];
  source.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  expect(sha256(JSON.stringify(source))).toBe(generation.sourceFingerprint);
  const specification = source.filter(([path]) => path === "pnpm-lock.yaml" || path === "package.json" || path.endsWith(`${sep}package.json`));
  const sealedEntries = version === 1 ? dependencyEntries : dependencyEntries.filter(([path]) =>
    !moduleRoots.some((modules) => path === join(modules, taskState) || path.startsWith(`${join(modules, taskState)}${sep}`)));
  // Policy 4 used a private install and the literal "slot" domain. This
  // fixture has no .npmrc files; do not derive old identity from policy 5.
  const dependenciesFingerprint = version === 4
    ? sha256(JSON.stringify(["slot", process.version, process.platform, process.arch, specification, []]))
    : version === 3
      ? sha256(JSON.stringify(["checkout", process.version, process.platform, process.arch, specification]))
      : sha256(JSON.stringify([process.version, process.platform, process.arch, specification, sealedEntries]));
  const compatibilitySource = sha256(JSON.stringify(source.filter(([path]) => !path.startsWith(`apps${sep}desktop${sep}src${sep}renderer${sep}`))));
  const legacy = { ...generation, dependenciesFingerprintVersion: version === 1 ? undefined : version, dependenciesFingerprint, compatibilityFingerprint: sha256(`${compatibilitySource}:${dependenciesFingerprint}`) };
  const descriptorPath = join(slotsRoot, generation.slot, "generation.json");
  await write(descriptorPath, JSON.stringify(legacy)); // Policy 1 alone omitted the version field.
  return { ...fixtureState, generation, legacy, snapshot, descriptorPath };
}

async function reopen(slotsRoot: string, repository: string) {
  const manager = await openSlots(slotsRoot, repository, { runBuild: compiled });
  managers.push(manager);
  return manager;
}

describe("host-owned lifecycle A/B storage", () => {
  it("reopens an older artifact inventory and builds its replacement", async () => {
    const { manager, repository, slotsRoot } = await fixture();
    const generation = await manager.buildCandidate();
    await manager.publish(generation);
    await manager.close();
    const snapshot = snapshotOf(generation);
    // Reproduce a generation sealed before core Voice and Todo assets.
    // The retired extensions directory is no longer part of a fresh native build.
    await fs.mkdir(join(snapshot, "packages/core/dist/extensions"), { recursive: true });
    await fs.writeFile(join(snapshot, "packages/core/dist/extensions/cohere-dictation.mjs"), "export {};\n");
    await fs.rm(join(snapshot, "packages/core/dist/built-in-plugins/todo-board/com.promi/tools/main.mjs"));
    await fs.rm(join(snapshot, "packages/core/dist/built-in-plugins"), { recursive: true });
    const hash = createHash("sha256");
    async function inventory(path: string): Promise<void> {
      const stat = await fs.stat(join(snapshot, path));
      if (stat.isDirectory()) {
        for (const name of (await fs.readdir(join(snapshot, path))).sort()) await inventory(`${path}/${name}`);
      } else {
        const bytes = await fs.readFile(join(snapshot, path));
        hash.update(JSON.stringify([path, { hash: sha256(bytes), size: bytes.length, mode: stat.mode & 0o777 }]));
      }
    }
    await inventory("packages/core/dist");
    await inventory("apps/desktop/out/renderer");
    const older = { ...generation, outputFingerprint: hash.digest("hex") };
    await write(join(slotsRoot, generation.slot, "generation.json"), JSON.stringify(older));

    const reopened = await reopen(slotsRoot, repository);
    expect(await reopened.current()).toEqual(older);
    const replacement = await reopened.buildCandidate();
    await reopened.publish(replacement);
    expect(await reopened.current()).toEqual(replacement);
    // Saved output is not rehashed, including an unused previous build.
    await fs.rm(join(snapshot, "packages/core/dist/serve.mjs"));
    expect(await reopened.standby()).toEqual(older);
  });

  it.each([
    ...nativeDistributionAssets,
    "prepare-native-profile.mjs",
    "built-in-plugins/todo-board/com.promi/tools/main.mjs",
    "built-in-plugins/todo-board/plugin.json",
    "built-in-plugins/todo-board/com.promi/ui/board.html",
    "built-in-plugins/todo-board/skills/kanban-todo/SKILL.md",
  ])("refuses a candidate missing required compiled asset %s", async (asset) => {
    const { manager } = await fixture(async (request) => {
      await compiled(request);
      await fs.rm(join(request.snapshotRoot, "packages/core/dist", asset));
    });
    await expect(manager.buildCandidate()).rejects.toThrow();
    expect(await manager.current()).toBeNull();
  });

  it("captures changed dependency declarations without an adoption flag and keeps rollback conservative", async () => {
    const { repository, slotsRoot, manager } = await fixture();
    const original = await manager.buildCandidate();
    await manager.publish(original);
    await manager.close();
    await write(join(repository, "package.json"), '{"name":"fixture","private":true,"scripts":{"start:fresh":"launcher"}}');
    await write(join(repository, "node_modules/external/index.js"), "export const dep = 2;");
    const startup = await reopen(slotsRoot, repository);
    const candidate = await startup.buildCandidate();
    expect(candidate.dependenciesFingerprint).not.toBe(original.dependenciesFingerprint);
    expect((await startup.current())?.id).toBe(original.id);
    await startup.publish(candidate);
    expect((await startup.current())?.id).toBe(candidate.id);
    expect(compatibleRollback(candidate, await startup.standby())).toBe(false);
    await expect(startup.publish(original)).rejects.toThrow("rollback compatibility");
  });

  it("checks new candidate declarations without blocking rebuild on damaged saved output", async () => {
    const { repository, manager } = await fixture();
    const original = await manager.buildCandidate();
    await manager.publish(original);
    const candidate = await manager.buildCandidate();
    await write(join(repository, "pnpm-lock.yaml"), "new declaration after compilation");
    await expect(manager.publish(candidate)).rejects.toThrow("Dependency declarations changed");
    expect((await manager.current())?.id).toBe(original.id);
    await manager.discardCandidate();
    await write(original.coreEntry, "damaged active build");
    const replacement = await manager.buildCandidate();
    await manager.publish(replacement);
    expect((await manager.current())?.id).toBe(replacement.id);
  });

  it("captures dirty local sources without installed packages and leaves live outputs alone", async () => {
    const { repository, slotsRoot, manager } = await fixture(async (request) => {
      expect(await fs.readFile(join(request.snapshotRoot, "packages/config/src/index.ts"), "utf8"))
        .toBe("export const config = 1;");
      await expect(fs.stat(join(request.snapshotRoot, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fs.readFile(join(request.snapshotRoot, "untracked.ts"), "utf8")).toBe("local untracked change");
      await compiled(request);
    });
    await write(join(repository, "untracked.ts"), "local untracked change");
    await write(join(repository, "packages/core/dist/serve.mjs"), "LIVE CORE");
    await write(join(repository, "apps/desktop/out/renderer/index.html"), "LIVE RENDERER");
    const candidate = await manager.buildCandidate();
    expect(candidate.slot).toBe("A");
    expect(candidate.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(await manager.current()).toBeNull();
    await manager.publish(candidate);
    expect(await manager.current()).toEqual(candidate);
    expect(await fs.readFile(join(repository, "packages/core/dist/serve.mjs"), "utf8")).toBe("LIVE CORE");
    expect(await fs.readFile(join(repository, "apps/desktop/out/renderer/index.html"), "utf8")).toBe("LIVE RENDERER");
    expect((await fs.readdir(slotsRoot)).sort()).toEqual(["A", "B", "current.json"]);
  });

  it("ignores generated residue of a removed workspace, but not unowned dependencies beside source", async () => {
    const { repository, manager } = await fixture();
    const obsolete = join(repository, "packages/removed-plugin");
    await fs.mkdir(join(obsolete, "node_modules"), { recursive: true });
    await fs.symlink("/nonexistent-obsolete-store/package", join(obsolete, "node_modules/obsolete"));
    const candidate = await manager.buildCandidate();
    await manager.publish(candidate);
    await expect(fs.stat(join(dirname(dirname(dirname(dirname(candidate.coreEntry)))), "packages/removed-plugin/node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
    await write(join(obsolete, "index.js"), "export const needsLocalDependencies = true;");
    await expect(manager.buildCandidate()).rejects.toThrow("needs a package.json");
    expect((await manager.current())?.id).toBe(candidate.id);
  });

  it("ignores checkout module-root caches and installed package edits in declaration identity", async () => {
    const { repository, manager } = await fixture();
    await write(join(repository, "node_modules/.vite/results.json"), "first test run");
    const a = await manager.buildCandidate();
    await manager.publish(a);
    await write(join(repository, "node_modules/.vite/results.json"), "next test run");
    await write(join(repository, "packages/core/node_modules/.cache/loader"), "generated loader cache");
    const b = await manager.buildCandidate();
    expect(b.dependenciesFingerprint).toBe(a.dependenciesFingerprint);
    await manager.publish(b);
    await write(join(repository, "node_modules/external/index.js"), "dependency changed");
    const c = await manager.buildCandidate();
    expect(c.dependenciesFingerprint).toBe(a.dependenciesFingerprint);
  });

  it("omits pnpm-generated skill links while preserving repository skills through build and publication", async () => {
    const { repository, manager } = await fixture(async (request) => {
      const skills = join(request.snapshotRoot, ".agents/skills");
      expect(await fs.readFile(join(skills, "local/SKILL.md"), "utf8")).toBe("Repository skill");
      await expect(fs.lstat(join(skills, "pnpm-package-skill"))).rejects.toMatchObject({ code: "ENOENT" });
      // A private pnpm install can recreate dependency skill links. They must
      // also stay outside the post-build source fingerprint.
      await fs.symlink("../../node_modules/package/skills/example", join(skills, "pnpm-package-skill"));
      await compiled(request);
    });
    await write(join(repository, ".agents/skills/local/SKILL.md"), "Repository skill");
    await fs.symlink("../../node_modules/package/skills/example", join(repository, ".agents/skills/pnpm-package-skill"));
    const candidate = await manager.buildCandidate();
    await manager.publish(candidate);
    expect(await manager.current()).toEqual(candidate);
    expect(await fs.readlink(join(repository, ".agents/skills/pnpm-package-skill"))).toBe("../../node_modules/package/skills/example");
  });

  it("ignores task bookkeeping addition, change and removal at module roots across build, publish and reopen", async () => {
    let duringBuild = false;
    const { repository, slotsRoot, manager } = await fixture(async (request) => {
      await compiled(request);
      if (duringBuild) {
        for (const modules of moduleRoots) {
          await write(join(repository, modules, taskState, "latest.json"), "during build");
          await write(join(request.snapshotRoot, modules, taskState, "latest.json"), "loader bookkeeping");
        }
      }
    });
    const a = await manager.buildCandidate();
    await manager.publish(a);
    for (const modules of moduleRoots) {
      await write(join(repository, modules, taskState, "latest.json"), "first run");
      await write(join(repository, modules, taskState, "run.finished"), "");
    }
    duringBuild = true;
    const b = await manager.buildCandidate();
    expect(b.dependenciesFingerprint).toBe(a.dependenciesFingerprint);
    for (const modules of moduleRoots) await fs.rm(join(repository, modules, taskState), { recursive: true });
    await manager.publish(b);
    await manager.publish(a);
    await manager.close();
    const reopened = await reopen(slotsRoot, repository);
    expect(await reopened.current()).toEqual(a);
    expect(await reopened.standby()).toEqual(b);
    const c = await reopened.buildCandidate();
    expect(c.dependenciesFingerprint).toBe(a.dependenciesFingerprint);
    expect(JSON.parse(await fs.readFile(join(slotsRoot, c.slot, "generation.json"), "utf8")).dependenciesFingerprintVersion).toBe(5);
    for (const modules of moduleRoots) {
      await expect(fs.stat(join(snapshotOf(c), modules, taskState))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it.each([1, 2, 3, 4] as const)("reads old policy %s without rewriting it and makes conversion rollback incompatible", async (version) => {
    const { repository, slotsRoot, generation, legacy, snapshot, descriptorPath } = await legacyFixture(version);
    const originalDescriptor = await fs.readFile(descriptorPath, "utf8");
    const manager = await reopen(slotsRoot, repository);
    const a = await manager.current();
    expect(a).toEqual({ ...legacy, dependenciesFingerprintVersion: version });
    expect(a?.sourceFingerprint).toBe(generation.sourceFingerprint);
    expect(await fs.readFile(descriptorPath, "utf8")).toBe(originalDescriptor);
    const oldPackageBytes = await fs.readFile(join(snapshot, "node_modules/external/index.js"));
    await write(join(repository, "apps/desktop/src/renderer/index.html"), "renderer v2");
    const b = await manager.buildCandidate();
    expect(b.dependenciesFingerprintVersion).toBe(5);
    expect(compatibleRollback(a, b)).toBe(false);
    await manager.publish(b);
    await expect(manager.publish(a!)).rejects.toThrow("rollback compatibility is not proven");
    expect(await fs.readFile(descriptorPath, "utf8")).toBe(originalDescriptor);
    expect(await fs.readFile(join(snapshot, "node_modules", taskState, "latest.json"), "utf8")).toBe("legacy run");
    await manager.close();
    const reopened = await reopen(slotsRoot, repository);
    expect(await reopened.current()).toEqual(b);
    expect(await reopened.standby()).toEqual(a);
    expect(await fs.readFile(descriptorPath, "utf8")).toBe(originalDescriptor);
    expect(await fs.readFile(join(snapshot, "node_modules/external/index.js"))).toEqual(oldPackageBytes);
  });

  it("reads legacy metadata without checking package, source or output seals", async () => {
    const { slotsRoot, repository, snapshot, legacy } = await legacyFixture();
    await write(join(snapshot, "node_modules/external/index.js"), "changed package");
    await write(join(snapshot, "packages/core/src/serve.ts"), "changed source");
    await write(join(snapshot, "packages/core/dist/serve.mjs"), "changed output");
    const manager = await reopen(slotsRoot, repository);
    expect(await manager.current()).toEqual({ ...legacy, dependenciesFingerprintVersion: 1 });
  });

  it("rejects an unsupported descriptor format", async () => {
    const { slotsRoot, repository, descriptorPath, legacy } = await legacyFixture();
    await write(descriptorPath, JSON.stringify({ ...legacy, dependenciesFingerprintVersion: 999 }));
    await expect(openSlots(slotsRoot, repository)).rejects.toThrow("Unsupported dependency fingerprint version");
  });

  it("allows renderer-only binary rollback with the same dependency identity", async () => {
    const { repository, manager } = await fixture();
    const a = await manager.buildCandidate();
    await manager.publish(a);
    await write(join(repository, "apps/desktop/src/renderer/index.html"), "renderer v2");
    const b = await manager.buildCandidate();
    await manager.publish(b);
    await manager.publish(a);
    expect(await manager.current()).toEqual(a);
  });

  it("alternates fixed slots and clears old standby before the next failed build", async () => {
    let fail = false;
    const { manager, slotsRoot } = await fixture(async (request) => {
      if (fail) {
        expect(await fs.readdir(join(slotsRoot, "A"))).toEqual(["source"]);
        throw new Error("compile failed");
      }
      await compiled(request);
    });
    const a = await manager.buildCandidate();
    await manager.publish(a);
    const b = await manager.buildCandidate();
    expect(b.slot).toBe("B");
    expect(b.id).not.toBe(a.id);
    expect(await manager.current()).toEqual(a);
    await manager.publish(b);
    expect(await manager.standby()).toEqual(a);
    fail = true;
    await expect(manager.buildCandidate()).rejects.toThrow("compile failed");
    expect(await manager.current()).toEqual(b);
    expect(await manager.standby()).toBeNull();
    expect(await fs.readdir(join(slotsRoot, "A"))).toEqual([]);
    expect((await fs.readdir(slotsRoot)).sort()).toEqual(["A", "B", "current.json"]);
  });

  it("recovers the committed pointer, not an unpublished generation, on reopen", async () => {
    const { repository, slotsRoot, manager } = await fixture();
    const active = await manager.buildCandidate();
    await manager.publish(active);
    const unpublished = await manager.buildCandidate();
    await manager.close();
    const reopened = await openSlots(slotsRoot, repository, { runBuild: compiled });
    managers.push(reopened);
    expect(await reopened.current()).toEqual(active);
    expect(reopened.state().candidate).toBeNull();
    await expect(reopened.publish(unpublished)).rejects.toThrow("not the pending candidate");
    const replacement = await reopened.buildCandidate();
    expect(replacement.slot).toBe(unpublished.slot);
    expect(replacement.id).not.toBe(unpublished.id);
  });

  it("does not accept forged or stale generations, and discard never removes current", async () => {
    const { manager, slotsRoot } = await fixture();
    const a = await manager.buildCandidate();
    await manager.publish(a);
    const b = await manager.buildCandidate();
    await expect(manager.publish({ ...b, id: a.id })).rejects.toThrow("not the pending candidate");
    await manager.discardCandidate();
    await expect(manager.publish(b)).rejects.toThrow("not the pending candidate");
    expect(await manager.current()).toEqual(a);
    expect(await fs.readdir(join(slotsRoot, "B"))).toEqual([]);
  });

  it("permits exact-source binary rollback but refuses rollback across source changes", async () => {
    const { manager, repository } = await fixture();
    const a = await manager.buildCandidate();
    await manager.publish(a);
    const b = await manager.buildCandidate();
    await manager.publish(b);
    await manager.publish(a);
    expect(await manager.current()).toEqual(a);
    await write(join(repository, "packages/core/src/serve.ts"), "export const version = 2;");
    const changed = await manager.buildCandidate();
    await manager.publish(changed);
    await expect(manager.publish(a)).rejects.toThrow("rollback compatibility is not proven");
    expect(await manager.current()).toEqual(changed);
  });

  it.each(["pnpm-lock.yaml", "packages/core/package.json", "patches/local.patch"])("records dependency declaration changes in %s without changing current during preparation", async (path) => {
    const { manager, repository } = await fixture();
    const a = await manager.buildCandidate();
    await manager.publish(a);
    await write(join(repository, path), "dependency changed");
    const candidate = await manager.buildCandidate();
    expect(candidate.dependenciesFingerprint).not.toBe(a.dependenciesFingerprint);
    expect(compatibleRollback(a, candidate)).toBe(false);
    expect(await manager.current()).toEqual(a);
  });

  it("detects dependency declaration changes between compilation and publication", async () => {
    const { manager, repository } = await fixture();
    const a = await manager.buildCandidate();
    await manager.publish(a);
    const b = await manager.buildCandidate();
    await write(join(repository, "pnpm-lock.yaml"), "changed after build");
    await expect(manager.publish(b)).rejects.toThrow("Dependency declarations changed");
    expect(await manager.current()).toEqual(a);
  });

  it("rejects edits to the live checkout during compilation without changing current", async () => {
    let mutate = false;
    const { manager, repository } = await fixture(async (request) => {
      await compiled(request);
      if (mutate) await write(join(repository, "packages/core/src/serve.ts"), "concurrent edit");
    });
    const a = await manager.buildCandidate();
    await manager.publish(a);
    mutate = true;
    await expect(manager.buildCandidate()).rejects.toThrow("Checkout changed during build");
    expect(await manager.current()).toEqual(a);
  });

  it("rejects snapshot input mutation and output symlinks from the compiler", async () => {
    const { manager } = await fixture(async (request) => {
      await compiled(request);
      await write(join(request.snapshotRoot, "packages/core/src/serve.ts"), "mutated input");
    });
    await expect(manager.buildCandidate()).rejects.toThrow("Snapshot source changed");
    expect(await manager.current()).toBeNull();
    const second = await fixture(async (request) => {
      await compiled(request);
      const output = join(request.snapshotRoot, "packages/core/dist/serve.mjs");
      await fs.unlink(output);
      await fs.symlink(join(request.snapshotRoot, "packages/core/src/serve.ts"), output);
    });
    await expect(second.manager.buildCandidate()).rejects.toThrow("Symlink in build output");
  });

  it.each(["deploy-failure", "closure-failure", "cancel"] as const)("unit: production sealing %s preserves the accepted publication fence", async failure => {
    // Real seal/slot filesystem operations, but NO real pnpm child or production
    // dependency validation. The injected runner writes only synthetic packages.
    let mode: "ok" | typeof failure = "ok";
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const settled = new Promise<void>(resolve => { release = resolve; });
    const deployments: string[] = [];
    const { manager, slotsRoot, repository } = await fixture(async request => {
      await compiled(request);
      await write(join(request.snapshotRoot, "node_modules/dev-tool/package.json"), JSON.stringify({ name: "dev-tool" }));
      await write(join(request.snapshotRoot, "packages/core/node_modules/vite/package.json"), JSON.stringify({ name: "vite" }));
      await sealNativeSnapshot(request.snapshotRoot, async (command: string, args: string[], cwd: string, signal?: AbortSignal, onLog?: (line: string) => void) => {
        expect(command).toBe("pnpm");
        expect(args.slice(0, -1)).toEqual(["--node-linker=isolated", "--config.allow-unused-patches=true", "--filter", "@promi/core", "deploy", "--prod", "--legacy"]);
        expect(cwd).toBe(request.snapshotRoot);
        expect(signal).toBe(request.signal);
        expect(onLog).toBe(request.onLog);
        const deploy = args[args.length - 1]!;
        deployments.push(deploy);
        await write(join(deploy, "node_modules/@promi/runtime/package.json"), JSON.stringify({ name: "@promi/runtime", version: "1.0.1" }));
        await write(join(deploy, "node_modules/.pnpm/native-leaf@1/node_modules/native-leaf/package.json"), JSON.stringify({ name: "native-leaf", version: "1.0.0" }));
        await fs.symlink("@promi/runtime", join(deploy, "node_modules/runtime-link"));
        if (mode === "deploy-failure") throw new Error("unit deploy failure");
        if (mode === "closure-failure") {
          await write(join(deploy, "node_modules/.pnpm/unused/node_modules/@earendil-works/pi-coding-agent/package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent" }));
        }
        if (mode === "cancel") {
          entered();
          await settled; // Stay pending after abort until the injected child settles.
          signal?.throwIfAborted();
        }
      }, request.signal, request.onLog);
      await expect(fs.stat(join(request.snapshotRoot, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fs.stat(join(request.snapshotRoot, "packages/core/node_modules/vite"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fs.readlink(join(request.snapshotRoot, "packages/core/node_modules/runtime-link"))).toBe("@promi/runtime");
    });
    const accepted = await manager.buildCandidate();
    expect(await manager.current()).toBeNull();
    await manager.publish(accepted);
    const pointerPath = join(slotsRoot, "current.json");
    const acceptedPointer = await fs.readFile(pointerPath);
    const acceptedDescriptorPath = join(slotsRoot, accepted.slot, "generation.json");
    const acceptedDescriptor = await fs.readFile(acceptedDescriptorPath);
    const acceptedPackagePath = join(snapshotOf(accepted), "packages/core/node_modules/@promi/runtime/package.json");
    const acceptedPackage = await fs.readFile(acceptedPackagePath);
    mode = failure;
    const controller = new AbortController();
    const building = manager.buildCandidate({ signal: controller.signal });
    const rejected = expect(building).rejects.toThrow(failure === "deploy-failure" ? /unit deploy failure/ : failure === "closure-failure" ? /Physical Coding Agent/ : /abort/i);
    if (failure === "cancel") {
      await started;
      try {
        controller.abort();
        await expect(manager.buildCandidate()).rejects.toThrow("operation already in progress");
        await expect(manager.discardCandidate()).rejects.toThrow("operation already in progress");
        expect(await fs.readFile(pointerPath)).toEqual(acceptedPointer);
      } finally { release(); }
    }
    await rejected;
    expect(await manager.current()).toEqual(accepted);
    expect(manager.state().candidate).toBeNull();
    expect(await fs.readFile(pointerPath)).toEqual(acceptedPointer);
    expect(await fs.readFile(acceptedDescriptorPath)).toEqual(acceptedDescriptor);
    expect(await fs.readFile(acceptedPackagePath)).toEqual(acceptedPackage);
    for (const deploy of deployments) {
      await expect(fs.stat(dirname(deploy))).rejects.toMatchObject({ code: "ENOENT" });
    }
    mode = "ok";
    const retry = await manager.buildCandidate();
    // Even a completed seal is not publication or host acceptance.
    expect(await manager.current()).toEqual(accepted);
    expect(await fs.readFile(pointerPath)).toEqual(acceptedPointer);
    expect(manager.state().candidate?.id).toBe(retry.id);
    await manager.discardCandidate();
    expect(await manager.current()).toEqual(accepted);
    await manager.close();
    const reopened = await reopen(slotsRoot, repository);
    expect(await reopened.current()).toEqual(accepted);
  });

  it("preserves current on cancellation and serializes mutation until the runner settles", async () => {
    let block = false;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const { manager } = await fixture(async (request) => {
      if (!block) return compiled(request);
      entered();
      await new Promise<void>((_resolve, reject) => {
        request.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
      });
    });
    const a = await manager.buildCandidate();
    await manager.publish(a);
    block = true;
    const controller = new AbortController();
    const building = manager.buildCandidate({ signal: controller.signal });
    const rejected = expect(building).rejects.toThrow("cancelled");
    await started;
    await expect(manager.buildCandidate()).rejects.toThrow("operation already in progress");
    await expect(manager.discardCandidate()).rejects.toThrow("operation already in progress");
    controller.abort();
    await rejected;
    expect(await manager.current()).toEqual(a);
    expect(manager.state().candidate).toBeNull();
  });

  it("fails closed on a symlinked slot without deleting its target", async () => {
    const { manager, root, slotsRoot } = await fixture();
    const a = await manager.buildCandidate();
    await manager.publish(a);
    const outside = join(root, "outside");
    await write(join(outside, "keep.txt"), "keep me");
    await fs.rm(join(slotsRoot, "B"), { recursive: true });
    await fs.symlink(outside, join(slotsRoot, "B"), "junction");
    await expect(manager.buildCandidate()).rejects.toMatchObject({ name: "SlotStateError", cause: expect.objectContaining({ message: expect.stringContaining("Symlink in owned path") }) });
    expect(await fs.readFile(join(outside, "keep.txt"), "utf8")).toBe("keep me");
    expect(await manager.current()).toEqual(a);
  });

  it("rejects symlinked source and changed output bytes", async () => {
    const { manager, repository, root } = await fixture();
    await write(join(root, "outside.ts"));
    await fs.symlink(join(root, "outside.ts"), join(repository, "alias.ts"));
    await expect(manager.buildCandidate()).rejects.toThrow("Symlinked source");
    await fs.unlink(join(repository, "alias.ts"));
    const candidate = await manager.buildCandidate();
    await write(candidate.coreEntry, "tampered");
    await expect(manager.publish(candidate)).rejects.toThrow("Slot build output changed");
    expect(await manager.current()).toBeNull();
  });

  it("keeps the old pointer when its fixed staging file cannot be safely written", async () => {
    const { manager, repository, slotsRoot, root } = await fixture();
    const a = await manager.buildCandidate();
    await manager.publish(a);
    const b = await manager.buildCandidate();
    const victim = join(root, "must-not-overwrite");
    await write(victim, "original");
    await fs.symlink(victim, join(slotsRoot, "current.json.tmp"));
    await expect(manager.publish(b)).rejects.toMatchObject({ name: "SlotStateError" });
    expect(await fs.readFile(victim, "utf8")).toBe("original");
    expect(() => manager.state()).toThrow("closed");
    await expect(openSlots(slotsRoot, repository, { runBuild: compiled, repairStandby: true, expectedCurrent: b }))
      .rejects.toThrow("no longer refers to the running application");
    expect((await fs.lstat(join(slotsRoot, "current.json.tmp"))).isSymbolicLink()).toBe(true);
    const reopened = await openSlots(slotsRoot, repository, { runBuild: compiled, repairStandby: true });
    managers.push(reopened);
    expect(await reopened.current()).toEqual(a);
    expect((await fs.readdir(slotsRoot)).some(name => name.startsWith("current.json.tmp.recovery-"))).toBe(true);
    expect(await fs.readFile(victim, "utf8")).toBe("original");
  });

  it("rejects corrupt pointers and symlinked pointer files on reopen", async () => {
    const { manager, repository, slotsRoot, root } = await fixture();
    const candidate = await manager.buildCandidate();
    await manager.publish(candidate);
    await manager.close();
    const manifest = join(slotsRoot, "current.json");
    const contents = await fs.readFile(manifest, "utf8");
    await fs.writeFile(manifest, JSON.stringify({ version: 1, repositoryRoot: await fs.realpath(repository), current: { id: candidate.id, slot: "../escape" }, standby: null }));
    await expect(openSlots(slotsRoot, repository)).rejects.toThrow("Invalid or foreign");
    await fs.unlink(manifest);
    await write(join(root, "foreign.json"), contents);
    await fs.symlink(join(root, "foreign.json"), manifest);
    await expect(openSlots(slotsRoot, repository)).rejects.toThrow("Symlink in owned path");
  });
});
