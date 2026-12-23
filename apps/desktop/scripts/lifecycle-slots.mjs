import { spawn } from "node:child_process";
import { sealNativeSnapshot } from "../../../scripts/seal-native-snapshot.mjs";
import { nativeDistributionAssets } from "./native-distribution-assets.mjs";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Local-checkout A/B storage. The launcher MUST exclusively own root for the entire
 * manager lifetime (including across processes), and stop using standby before the
 * next build: two slots cannot also retain an extra rollback archive.
 *
 * await openSlots(root, repositoryRoot, { runBuild? }) -> manager. All methods are
 * async except state(), which is an in-memory diagnostic view. current()/standby()
 * read persisted descriptors without rehashing saved builds. buildCandidate() never changes
 * current. publish() is the commit point AFTER the host's readiness/health checks.
 * Descriptors record which dependency policy the generation uses.
 * publish(standby) permits only exact conservative compatibility equality.
 *
 * Builds run the existing core Vite config and browser build script IN THE SNAPSHOT,
 * with their ordinary output paths. In particular, core's closeBundle asset copier
 * writes a fixed dist/product-docs path; overriding Vite outDir alone is UNSAFE.
 * pnpm installs the captured lockfile inside standby before compilation. No Git,
 * desktop build, live installation, live dist, or live source mutation is used.
 *
 * New slots own their node_modules. pnpm reuses its shared package store through
 * clone-or-copy imports, never through links into the checkout or another slot.
 * New candidates have their source, declarations and output checked; saved package
 * trees are not recursively hashed. Old linked slots remain checkout-dependent.
 * Binary rollback compares recorded non-renderer source, dependency declarations
 * and Node identities; it cannot restore profile data or external changes.
 *
 * This detects ordinary concurrent edits, not adversarial ABA writes by the same OS
 * user. Portable Node lacks atomic directory snapshots/openat; root must be private
 * and trusted. Node, launch-time environment, global executables and profile-loaded
 * extensions remain outside the generation. Supervisor and toolchain updates
 * require a separate manual launch.
 * Build configurations/plugins are trusted local executable code, not sandboxed.
 * A pointer-write durability error poisons this manager: reopen it and inspect the
 * committed pointer before deciding which generation to run or remove.
 */
// Only fixed, host-authored failures are exposed as actionable build errors.
export class DependencyChangeError extends Error {
  constructor() {
    super("Dependency declarations changed while preparing this update. Try Apply local changes again after finishing checkout edits.");
    this.name = "DependencyChangeError";
  }
}
export class DependencyInstallError extends Error {
  constructor(cause) {
    super("Dependencies could not be installed from the saved lockfile. Check the launcher terminal, correct any package or lockfile errors, then try Apply local changes again.", { cause });
    this.name = "DependencyInstallError";
  }
}

export class SlotStateError extends Error {
  constructor(message, cause) { super(message, { cause }); this.name = "SlotStateError"; }
}
export class CheckoutError extends Error {
  constructor(cause) { super(String(cause?.message ?? cause), { cause }); this.name = "CheckoutError"; }
}

const OMIT = new Set([".git", "node_modules", "dist", "out", ".vite", ".cache", "coverage", "core-deploy"]);
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const CORE = "packages/core/dist/serve.mjs";
const CORE_ARTIFACTS = [
  ...nativeDistributionAssets,
  "serve.mjs", "prepare-native-profile.mjs", "bash-worker.mjs", "database-restore.mjs", "client.mjs",
  "product-docs/start.md", "product-docs/dev/start.md",
];
const RENDERER = "apps/desktop/out/renderer";
const owners = new Set();
const digest = (value) => createHash("sha256").update(value).digest("hex");
const inside = (root, path) => path === root || (!relative(root, path).startsWith(`..${sep}`) && relative(root, path) !== ".." && !isAbsolute(relative(root, path)));
const abort = (signal) => signal?.throwIfAborted();
const optionalStat = async (path) => {
  try { return await fs.lstat(path); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
};

// Resolve the caller's existing ancestors once (macOS /tmp is commonly an alias),
// but never accept a symlink at the owned root itself or below it.
async function createRoot(path) {
  const absolute = resolve(path);
  const existing = await optionalStat(absolute);
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("Slots root must be a real directory");
    return fs.realpath(absolute);
  }
  await fs.mkdir(dirname(absolute), { recursive: true, mode: 0o700 });
  const parent = await fs.realpath(dirname(absolute));
  const result = join(parent, relative(dirname(absolute), absolute));
  await fs.mkdir(result, { mode: 0o700 });
  return result;
}

async function safePath(root, path) {
  if (!inside(root, path)) throw new Error("Path escapes slots root");
  let cursor = root;
  for (const part of ["", ...relative(root, path).split(sep).filter(Boolean)]) {
    if (part) cursor = join(cursor, part);
    const stat = await optionalStat(cursor);
    if (!stat) break;
    if (stat.isSymbolicLink()) throw new Error(`Symlink in owned path: ${cursor}`);
  }
}

async function syncDirectory(path) {
  const handle = await fs.open(path, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

async function atomicJSON(root, path, value) {
  const temporary = `${path}.tmp`; // fixed, bounded; never an archive
  await safePath(root, path);
  await safePath(root, temporary);
  const handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`);
    await handle.sync();
  } finally { await handle.close(); }
  await fs.rename(temporary, path);
  await syncDirectory(dirname(path));
}

async function readJSON(root, path) {
  await safePath(root, path);
  const stat = await optionalStat(path);
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 16384) throw new Error(`Invalid manifest: ${path}`);
  return JSON.parse(await fs.readFile(path, "utf8"));
}

async function fileHash(path, signal, destination) {
  abort(signal);
  const input = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let output;
  try {
    const before = await input.stat();
    if (!before.isFile()) throw new Error(`Not a regular file: ${path}`);
    if (destination) output = await fs.open(destination, "wx", before.mode & 0o777);
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.max(1, Math.min(before.size, 128 * 1024)));
    let bytes = 0;
    while (bytes < before.size) {
      abort(signal);
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, before.size - bytes), null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      if (output) await output.writeFile(buffer.subarray(0, bytesRead));
      bytes += bytesRead;
    }
    const after = await input.stat();
    const live = await fs.lstat(path);
    if (before.ino !== live.ino || before.dev !== live.dev || before.size !== bytes || before.size !== after.size || before.size !== live.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || after.mtimeMs !== live.mtimeMs || after.ctimeMs !== live.ctimeMs) {
      throw new Error(`File changed while capturing: ${path}`);
    }
    if (output) {
      await output.chmod(before.mode & 0o777);
      await output.sync();
    }
    return { hash: hash.digest("hex"), size: bytes, mode: before.mode & 0o777 };
  } finally {
    await output?.close();
    await input.close();
  }
}

// Capture local source, excluding generated/dependency entries. pnpm publishes
// dependency skills as pnpm-* symlinks under .agents/skills and .claude/skills; those are installation
// artifacts, not source. Keep the repository's own skill files in the snapshot.
const DEPENDENCY_SKILL_DIRS = new Set([join(".agents", "skills"), join(".claude", "skills")]);
async function sourceInventory(root, { signal, destination } = {}) {
  const entries = [];
  const dependencyRoots = [];
  let bytes = 0;
  async function walk(path, rel) {
    abort(signal);
    const stat = await fs.lstat(path);
    if (entries.length >= 100000) throw new Error("Local snapshot exceeds the 100,000 entry limit");
    if (stat.isSymbolicLink()) throw new Error(`Symlinked source is unsupported: ${path}`);
    if (stat.isDirectory()) {
      if (destination) await fs.mkdir(join(destination, rel), { recursive: true, mode: 0o700 });
      entries.push([rel, "directory"]);
      const names = (await fs.readdir(path)).sort();
      for (const name of names) {
        if (name === "node_modules") {
          // Removed workspaces can leave only an obsolete node_modules tree.
          // It is generated residue, not an installation used by local source.
          if (!(await optionalStat(join(path, "package.json")))) {
            if (names.every((entry) => OMIT.has(entry))) continue;
            throw new Error(`Dependency directory beside source needs a package.json: ${path}`);
          }
          const modules = join(path, name);
          const info = await fs.lstat(modules);
          if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Dependency root must be a real directory: ${modules}`);
          dependencyRoots.push(join(rel, name));
        } else if (!OMIT.has(name)) {
          if (DEPENDENCY_SKILL_DIRS.has(rel) && name.startsWith("pnpm-")
            && (await fs.lstat(join(path, name))).isSymbolicLink()) continue;
          await walk(join(path, name), join(rel, name));
        }
      }
      if (destination) await syncDirectory(join(destination, rel));
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (bytes > 1024 * 1024 * 1024 || entries.length > 100000) throw new Error("Local snapshot exceeds the 1 GiB / 100,000 entry limit");
      const file = await fileHash(path, signal, destination && join(destination, rel));
      entries.push([rel, file.hash, file.mode]);
    } else throw new Error(`Unsupported source entry: ${path}`);
  }
  await walk(root, "");
  return { entries, dependencyRoots, fingerprint: digest(JSON.stringify(entries)) };
}

function dependencySpecification(inventory) {
  return inventory.entries.filter(([path]) => path === "pnpm-lock.yaml" || path === "pnpm-workspace.yaml" || path === ".pnpmfile.cjs" || path === "package.json" || path.endsWith(`${sep}package.json`) || path.startsWith(`patches${sep}`));
}

async function eachBounded(entries, operation) {
  let next = 0;
  let failure;
  // Wait for every in-flight operation before propagating failure to cleanup.
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (!failure) {
      const index = next++;
      if (index >= entries.length) return;
      try { await operation(entries[index]); }
      catch (error) { failure ??= { error }; }
    }
  }));
  if (failure) throw failure.error;
}

// Policies 1/2 sealed copied packages; 3 linked the checkout. Policy 4 installs
// privately per slot. Policy 5 seals production dependencies and uses a distinct
// identity domain so conversion from an unsealed private install cannot roll back.
const DEPENDENCIES_VERSION = 5;

function slotDependencies(inventory) {
  return digest(JSON.stringify(["sealed-slot", process.version, process.platform, process.arch,
    dependencySpecification(inventory), inventory.entries.filter(([path]) => basename(path) === ".npmrc")]));
}

// Conservative data compatibility: changes to any non-renderer source disable
// binary rollback. Renderer-only fixes can roll back without claiming that arbitrary
// core writes, migrations or plugin data transformations are reversible.
function compatibilitySource(inventory) {
  return digest(JSON.stringify(inventory.entries.filter(([path]) =>
    !path.startsWith(`apps${sep}desktop${sep}src${sep}renderer${sep}`))));
}

/** Install and compile only inside the inactive snapshot; never start the application. */
export async function buildLocalSnapshot({ snapshotRoot, signal, onLog = () => {}, onPhase = () => {} }) {
  onPhase("installing");
  try {
    await runChild("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--prod=false", "--reporter=append-only",
      "--pm-on-fail=error", "--no-runtime",
      "--config.package-import-method=clone-or-copy", "--config.node-linker=isolated",
      "--config.enable-global-virtual-store=false", "--config.virtual-store-type=project", "--config.virtual-store-dir=node_modules/.pnpm"],
    snapshotRoot, signal, onLog);
  } catch (error) {
    abort(signal);
    onLog(`Dependency installation failed: ${String(error?.message ?? error)}\n`);
    throw new DependencyInstallError(error);
  }
  onPhase("building");
  await runChild("pnpm", ["--filter", "@promi/runtime", "build"], snapshotRoot, signal, onLog);
  const core = join(snapshotRoot, "packages/core");
  const vite = join(core, "node_modules/vite/bin/vite.js");
  await runChild(process.execPath, [vite, "build", "--configLoader", "runner"], core, signal, onLog);
  await runChild(process.execPath, [join(snapshotRoot, "apps/desktop/scripts/build-browser.mjs")], join(snapshotRoot, "apps/desktop"), signal, onLog);
  await sealNativeSnapshot(snapshotRoot, runChild, signal, onLog);
}

function runChild(command, args, cwd, signal, onLog) {
  abort(signal);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      // Install scripts obey the captured pnpm allowBuilds policy. No shell or watcher.
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env: { ...process.env, NODE_ENV: "production" },
    });
    let failure;
    let killTimer;
    const kill = (kind) => {
      try {
        if (process.platform === "win32") child.kill(kind);
        else if (child.pid) process.kill(-child.pid, kind);
      } catch (error) { if (error.code !== "ESRCH") failure ??= error; }
    };
    const cancel = () => {
      kill("SIGTERM");
      killTimer ??= setTimeout(() => kill("SIGKILL"), 2000);
      killTimer.unref();
    };
    const log = (chunk, stream) => {
      try { onLog(chunk, stream); } catch (error) { failure ??= error; cancel(); }
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => log(chunk, "stdout"));
    child.stderr.on("data", chunk => log(chunk, "stderr"));
    child.on("error", (error) => { failure ??= error; });
    child.on("close", (code, childSignal) => {
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", cancel);
      if (failure) reject(failure);
      else if (signal?.aborted) reject(signal.reason ?? new Error("Build aborted"));
      else if (code !== 0) reject(new Error(`${basename(command)} failed (${code ?? childSignal})`));
      else resolvePromise();
    });
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}

async function outputSeal(snapshot, sync = false, signal) {
  const hash = createHash("sha256");
  async function walk(path) {
    abort(signal);
    const stat = await fs.lstat(path);
    if (stat.isSymbolicLink()) throw new Error(`Symlink in build output: ${path}`);
    if (stat.isDirectory()) {
      for (const name of (await fs.readdir(path)).sort()) await walk(join(path, name));
      if (sync) await syncDirectory(path);
    } else if (stat.isFile()) {
      hash.update(JSON.stringify([relative(snapshot, path), await fileHash(path, signal)]));
      if (sync) {
        const handle = await fs.open(path, "r");
        try { await handle.sync(); } finally { await handle.close(); }
      }
    } else throw new Error("Unsupported build output");
  }
  for (const path of [join(snapshot, "packages/core/dist"), join(snapshot, RENDERER)]) {
    await safePath(snapshot, path);
    await walk(path);
  }
  return hash.digest("hex");
}

async function requireCandidateArtifacts(snapshot) {
  // Today's required artifacts apply only to newly compiled candidates.
  // Saved generations keep their own inventory; extensions can change names.
  for (const path of [...CORE_ARTIFACTS.map((name) => `packages/core/dist/${name}`), `${RENDERER}/index.html`]) {
    if (!(await fs.lstat(join(snapshot, path))).isFile()) throw new Error(`Missing required build output: ${path}`);
  }
}

export async function openSlots(rootPath, repositoryPath, { runBuild = buildLocalSnapshot, repairStandby = false, expectedCurrent } = {}) {
  const root = await createRoot(rootPath);
  const repositoryRoot = await fs.realpath(repositoryPath);
  if (inside(repositoryRoot, root) || inside(root, repositoryRoot)) throw new Error("Slots root and repository must be separate trees");
  if (process.platform !== "win32" && ((await fs.stat(root)).mode & 0o077)) throw new Error("Slots root must be private (mode 0700)");
  if (owners.has(root)) throw new Error("Slots root already has an owner in this process");
  const manifestPath = join(root, "current.json");
  const slotPath = (slot) => join(root, slot);
  const snapshotPath = (slot) => join(slotPath(slot), "source");
  let pointer = await readJSON(root, manifestPath);
  const validRef = (ref) => ref === null || (ref && ["A", "B"].includes(ref.slot) && typeof ref.id === "string" && UUID.test(ref.id));
  if (pointer && (pointer.version !== 1 || pointer.repositoryRoot !== repositoryRoot || !validRef(pointer.current) || !validRef(pointer.standby) || (pointer.current && pointer.current.slot === pointer.standby?.slot) || (!pointer.current && pointer.standby))) {
    throw new Error("Invalid or foreign slot pointer manifest");
  }
  pointer ??= { version: 1, repositoryRoot, current: null, standby: null };
  if (expectedCurrent && (pointer.current?.id !== expectedCurrent.id || pointer.current?.slot !== expectedCurrent.slot)) {
    throw new SlotStateError("The saved build no longer refers to the running application.");
  }
  async function aside(path) {
    // Rename the directory entry itself. Never follow an untrusted staging link.
    await fs.rename(path, `${path}.recovery-${randomUUID()}`);
    await syncDirectory(root);
  }
  const pointerTemp = await optionalStat(`${manifestPath}.tmp`);
  if (repairStandby && pointerTemp && (!pointerTemp.isFile() || pointerTemp.isSymbolicLink())) await aside(`${manifestPath}.tmp`);
  for (const slot of ["A", "B"]) {
    const path = slotPath(slot);
    const info = await optionalStat(path);
    if (info && (!info.isDirectory() || info.isSymbolicLink()) && repairStandby && pointer.current?.slot !== slot) await aside(path);
    await safePath(root, path);
    await fs.mkdir(path, { recursive: true, mode: 0o700 });
  }
  let candidate = null;
  let busy = false;
  let closed = false;
  const assertOpen = () => { if (closed) throw new Error("Slots manager is closed"); };
  async function exclusive(action) {
    assertOpen();
    if (busy) throw new Error("Slot operation already in progress");
    busy = true;
    try { return await action(); } finally { busy = false; }
  }
  async function persist(next) {
    try {
      await atomicJSON(root, manifestPath, next);
      pointer = next;
    } catch (error) {
      // rename may have committed before directory fsync failed. Never continue
      // with stale in-memory ownership and risk clearing the disk's current slot.
      closed = true;
      owners.delete(root);
      throw new SlotStateError("The saved build pointer could not be written safely.", error);
    }
  }
  async function descriptor(ref) {
    if (!ref) return null;
    const value = await readJSON(root, join(slotPath(ref.slot), "generation.json"));
    const snapshot = snapshotPath(ref.slot);
    if (!value || value.id !== ref.id || value.slot !== ref.slot || value.coreEntry !== join(snapshot, CORE) || value.rendererOutput !== join(snapshot, RENDERER) || ![value.sourceFingerprint, value.dependenciesFingerprint, value.compatibilityFingerprint, value.outputFingerprint].every((hash) => typeof hash === "string" && HASH.test(hash))) {
      throw new Error("Invalid slot generation descriptor");
    }
    const { dependenciesFingerprintVersion = 1 } = value;
    if (![1, 2, 3, 4, DEPENDENCIES_VERSION].includes(dependenciesFingerprintVersion)) throw new Error("Unsupported dependency fingerprint version");
    await safePath(root, value.coreEntry);
    await safePath(root, value.rendererOutput);
    return { ...value, dependenciesFingerprintVersion };
  }
  // Saved builds are trusted local artifacts. Read their metadata without
  // rehashing source, dependencies or outputs against the current Node runtime.
  await descriptor(pointer.current);
  try { await descriptor(pointer.standby); }
  catch (error) {
    if (!repairStandby) throw error;
    // The validated current generation remains a fallback. The next build can
    // clear the inactive slot after durably removing its invalid reference.
    await persist({ ...pointer, standby: null });
  }
  async function verifyCandidate(value) {
    const snapshot = snapshotPath(value.slot);
    if (await outputSeal(snapshot) !== value.outputFingerprint) throw new Error("Slot build output changed");
    const source = await sourceInventory(snapshot);
    if (source.fingerprint !== value.sourceFingerprint) throw new Error("Slot source changed");
    if (slotDependencies(source) !== value.dependenciesFingerprint) throw new DependencyChangeError();
    if (value.compatibilityFingerprint !== digest(`${compatibilitySource(source)}:${value.dependenciesFingerprint}`)) throw new Error("Invalid compatibility fingerprint");
  }
  if (owners.has(root)) throw new Error("Slots root already has an owner in this process");
  owners.add(root);
  async function clear(slot) {
    if (pointer.current?.slot === slot) throw new Error("Refusing to overwrite current slot");
    await safePath(root, slotPath(slot));
    // rm does not follow symlinks inside a directory. Explicitly reject a replaced
    // slot root; contained dependency links inside source are only unlinked.
    await fs.rm(slotPath(slot), { recursive: true, force: true });
    await fs.mkdir(slotPath(slot), { mode: 0o700 });
    await syncDirectory(root);
  }
  const savedDescriptor = async ref => {
    assertOpen();
    try { return await descriptor(ref); }
    catch (error) { throw new SlotStateError("Saved build metadata could not be read.", error); }
  };
  const current = () => savedDescriptor(pointer.current);
  const standby = () => savedDescriptor(pointer.standby);
  const checkout = async (path, options) => {
    try { return await sourceInventory(path, options); }
    catch (error) { abort(options?.signal); throw new CheckoutError(error); }
  };
  return {
    state() {
      assertOpen();
      return structuredClone({ current: pointer.current, standby: pointer.standby, candidate, building: busy });
    },
    current,
    standby,
    async buildCandidate({ signal, onLog, onPhase } = {}) {
      return exclusive(async () => {
        abort(signal);
        await current();
        onLog?.("Checking local dependency declarations.\n");
        const source = await checkout(repositoryRoot, { signal });
        const dependenciesFingerprint = slotDependencies(source);
        const slot = pointer.current?.slot === "A" ? "B" : "A";
        // Remove the standby reference durably BEFORE clearing its bytes.
        await persist({ ...pointer, standby: null });
        candidate = null;
        try { await clear(slot); }
        catch (error) { throw new SlotStateError("The inactive build directory could not be prepared.", error); }
        const snapshotRoot = snapshotPath(slot);
        try {
          onLog?.("Capturing local checkout into standby slot.\n");
          const captured = await checkout(repositoryRoot, { signal, destination: snapshotRoot });
          if (captured.fingerprint !== source.fingerprint || JSON.stringify(captured.dependencyRoots) !== JSON.stringify(source.dependencyRoots)) throw new CheckoutError(new Error("Checkout changed while capturing snapshot"));
          await runBuild({ snapshotRoot, signal, onLog, onPhase });
          abort(signal);
          const after = await checkout(repositoryRoot, { signal });
          if (after.fingerprint !== source.fingerprint) throw new CheckoutError(new Error("Checkout changed during build"));
          if ((await sourceInventory(snapshotRoot, { signal })).fingerprint !== source.fingerprint) throw new Error("Snapshot source changed during build");
          const outputFingerprint = await outputSeal(snapshotRoot, true, signal);
          await requireCandidateArtifacts(snapshotRoot);
          abort(signal);
          const value = {
            id: randomUUID(), slot,
            coreEntry: join(snapshotRoot, CORE),
            rendererOutput: join(snapshotRoot, RENDERER),
            sourceFingerprint: source.fingerprint,
            dependenciesFingerprint,
            dependenciesFingerprintVersion: DEPENDENCIES_VERSION,
            compatibilityFingerprint: digest(`${compatibilitySource(source)}:${dependenciesFingerprint}`),
            outputFingerprint,
          };
          await atomicJSON(root, join(slotPath(slot), "generation.json"), value);
          candidate = value;
          return structuredClone(value);
        } catch (error) {
          try { await clear(slot); }
          catch (cleanup) { throw new SlotStateError("The failed candidate could not be cleared.", cleanup); }
          throw error;
        }
      });
    },
    async publish(value) {
      return exclusive(async () => {
        const isCandidate = candidate?.id === value?.id && candidate?.slot === value?.slot;
        const isStandby = pointer.standby?.id === value?.id && pointer.standby?.slot === value?.slot;
        if (!isCandidate && !isStandby) throw new Error("Generation is not the pending candidate or standby");
        const checked = await descriptor(isCandidate ? candidate : pointer.standby);
        if (isCandidate) await verifyCandidate(checked);
        if (!Object.entries(checked).every(([key, entry]) => value[key] === entry)) throw new Error("Generation descriptor was modified");
        const active = await current();
        if (isStandby && active?.compatibilityFingerprint !== checked.compatibilityFingerprint) throw new Error("Binary rollback compatibility is not proven; manual recovery required");
        if (isCandidate && checked.dependenciesFingerprintVersion === DEPENDENCIES_VERSION) {
          if (slotDependencies(await sourceInventory(repositoryRoot)) !== checked.dependenciesFingerprint) throw new DependencyChangeError();
        }
        await persist({ ...pointer, current: { id: checked.id, slot: checked.slot }, standby: pointer.current });
        candidate = null;
        return checked;
      });
    },
    async discardCandidate() {
      return exclusive(async () => {
        if (!candidate) return;
        const slot = candidate.slot;
        candidate = null;
        await clear(slot);
      });
    },
    async close() {
      if (closed) return;
      if (busy) throw new Error("Cannot close slots during an operation");
      closed = true;
      owners.delete(root);
    },
  };
}
