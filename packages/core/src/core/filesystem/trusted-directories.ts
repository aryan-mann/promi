import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { AppPaths } from "@promi/config";
import {
  trustedDirectoryGrantSchema,
  type TrustedDirectoryAccess,
  type TrustedDirectoryGrant,
  type FilesystemAccess,
  type TrustedDirectoryMutation,
  type UnreadableSettingsFile,
} from "@promi/protocol";
import { z } from "zod";
import { refuseNewerStore } from "../lifecycle/profile-version.js";
import {
  readSettingsJson,
  setAsideSettingsFile,
  unreadableSettingsFile,
  UnreadableSettingsFileError,
  writeSettingsFileDurably,
} from "../config/settings-file.js";

const STORE_VERSION = 2;
const MAX_DIRECTORIES = 100;
const SYSTEM_TEMP_DIRECTORY = tmpdir();
const storedTrustedDirectoriesSchema = z.object({
  version: z.literal(STORE_VERSION),
  directories: z.array(trustedDirectoryGrantSchema).max(MAX_DIRECTORIES),
}).strict();
const previousTrustedDirectoriesSchema = z.object({
  version: z.literal(1),
  directories: z.array(z.string().min(1).max(4_096)).max(MAX_DIRECTORIES),
}).strict();

export interface TrustedDirectoryDescription {
  workspaceDirectory: string;
  artifactsDirectory: string;
  /** Read-only executable and toolchain roots derived from the launch-time PATH. */
  implicitReadOnlyDirectories: string[];
  globalTrustedDirectories: TrustedDirectoryGrant[];
  chatTrustedDirectories: TrustedDirectoryGrant[];
}

export interface TrustedDirectoryPolicy {
  describe(): TrustedDirectoryDescription;
  /** Roots shown in user-facing filesystem discovery; excludes implicit tooling roots. */
  listedRoots(): string[];
  readRoots(): string[];
  privateUploadPaths?(): string[];
  protectedUploadWritePaths?(): string[];
  assertUploadRead?(requested: string, canonical: string): void;
  writeRoots(): string[];
  resolveTrustedPath(input: string, access?: "read" | "write"): string;
  resolveWritablePath(input: string): string;
  /** Expand a leading `~` to the user's home without resolving or checking trust. */
  expandPath(input: string): string;
  subscribe(listener: () => void): () => void;
}

export interface PreparedTrustedDirectoryMutation {
  next: TrustedDirectoryGrant[];
  added: TrustedDirectoryGrant[];
  removed: TrustedDirectoryGrant[];
}

/** Persist and enforce the filesystem roots explicitly available to regular chats. */
export class TrustedDirectories {
  private directories: TrustedDirectoryGrant[] = [];
  private unreadableFile: UnreadableSettingsFile | undefined;
  private readonly implicitToolingDirectories: string[];
  private readonly listeners = new Set<() => void>();
  private readonly sessionListeners = new Map<string, Set<() => void>>();

  constructor(
    private readonly paths: AppPaths,
    environment: NodeJS.ProcessEnv = process.env,
    private readonly uploads?: Pick<import("../chats/uploads.js").ChatUploads, "readableRoot" | "protects" | "privatePaths" | "protectedWritePaths">,
  ) {
    this.implicitToolingDirectories = deriveImplicitToolingDirectories(
      paths.home,
      environment.PATH,
    );
    this.load();
  }

  /** The broken trusted-directories.json Promi is refusing to use or overwrite, if any. */
  unreadable(): UnreadableSettingsFile | undefined {
    return this.unreadableFile;
  }

  /** Re-read additional roots after the user edits or repairs the file. */
  reload(): FilesystemAccess {
    this.load();
    this.publish();
    return this.snapshot();
  }

  /** Set an unreadable file aside and continue with no additional roots. */
  resetUnreadable(now = new Date()): FilesystemAccess {
    // A file the user repaired in the meantime is kept rather than discarded.
    this.load();
    if (this.unreadableFile) {
      setAsideSettingsFile(this.paths.trustedDirectoriesFile, now);
      this.directories = [];
      this.unreadableFile = undefined;
      this.write();
    }
    this.publish();
    return this.snapshot();
  }

  snapshot(): FilesystemAccess {
    return {
      workspaceDirectory: this.paths.workspaceDir,
      includedDirectories: [...new Map(this.productRoots().reverse().map(folder => [folder.path, folder])).values()].reverse(),
      trustedDirectories: this.directories.map((directory) => ({ ...directory })),
    };
  }

  policy(
    sessionId: string,
    chatDirectories: () => readonly TrustedDirectoryGrant[],
    cwd = this.paths.workspaceDir,
  ): TrustedDirectoryPolicy {
    return {
      describe: () => ({
        workspaceDirectory: this.paths.workspaceDir,
        artifactsDirectory: this.paths.artifactsDir,
        implicitReadOnlyDirectories: this.implicitToolingRoots().map((directory) => directory.path),
        globalTrustedDirectories: this.directories.map((directory) => ({ ...directory })),
        chatTrustedDirectories: chatDirectories().map((directory) => ({ ...directory })),
      }),
      listedRoots: () => this.rootsFor(chatDirectories(), "read", false)
        .filter((root) => !samePath(root, canonicalRoot(this.paths.sharedAgentsDir))),
      readRoots: () => this.rootsFor(chatDirectories(), "read"),
      writeRoots: () => this.rootsFor(chatDirectories(), "write"),
      privateUploadPaths: () => this.uploads
        ? this.uploads.readableRoot() ? this.uploads.privatePaths() : this.uploads.protectedWritePaths()
        : [],
      protectedUploadWritePaths: () => this.uploads?.protectedWritePaths() ?? [],
      assertUploadRead: (requested, canonical) => this.readUpload(requested, canonical, "read"),
      resolveTrustedPath: (input, access = "read") =>
        this.resolveTrustedPathFor(input, chatDirectories(), access, cwd),
      resolveWritablePath: (input) =>
        this.resolveWritablePathFor(input, chatDirectories(), cwd),
      expandPath: (input) => expandHomePath(input, this.paths.home),
      subscribe: (listener) => {
        const unsubscribeGlobal = this.subscribe(listener);
        const listeners = this.sessionListeners.get(sessionId) ?? new Set<() => void>();
        listeners.add(listener);
        this.sessionListeners.set(sessionId, listeners);
        return () => {
          unsubscribeGlobal();
          listeners.delete(listener);
          if (listeners.size === 0) this.sessionListeners.delete(sessionId);
        };
      },
    };
  }

  add(input: string, access: TrustedDirectoryAccess = "read-write"): FilesystemAccess {
    if (this.unreadableFile) throw new UnreadableSettingsFileError(this.unreadableFile);
    const candidate = this.canonicalizeDirectory(input);
    if (this.fixedProductRoots().some((root) => samePath(candidate, root.path))) {
      return this.snapshot();
    }
    const existing = this.directories.find((directory) => samePath(directory.path, candidate));
    if (existing?.access === access) return this.snapshot();
    if (!existing && this.directories.length >= MAX_DIRECTORIES) {
      throw new Error(`No more than ${MAX_DIRECTORIES} additional trusted directories can be added`);
    }
    this.directories = existing
      ? this.directories.map((directory) =>
          samePath(directory.path, candidate) ? { path: candidate, access } : directory)
      : [...this.directories, { path: candidate, access }];
    this.write();
    this.publish();
    return this.snapshot();
  }

  remove(input: string): FilesystemAccess {
    if (this.unreadableFile) throw new UnreadableSettingsFileError(this.unreadableFile);
    const candidate = this.canonicalizeRemovalPath(input);
    const next = this.directories.filter((directory) => !samePath(directory.path, candidate));
    if (next.length === this.directories.length) return this.snapshot();
    this.directories = next;
    this.write();
    this.publish();
    return this.snapshot();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notifySession(sessionId: string): void {
    for (const listener of this.sessionListeners.get(sessionId) ?? []) listener();
  }

  modifyOverlay(
    current: readonly TrustedDirectoryGrant[],
    mutation: TrustedDirectoryMutation,
  ): TrustedDirectoryGrant[] {
    return this.prepareOverlay(current, mutation).next;
  }

  prepareOverlay(
    current: readonly TrustedDirectoryGrant[],
    mutation: TrustedDirectoryMutation,
  ): PreparedTrustedDirectoryMutation {
    const additions = (mutation.add ?? []).map((directory) => ({
      path: this.canonicalizeDirectory(directory.path),
      access: directory.access,
    }));
    const removals = (mutation.remove ?? []).map((directory) =>
      this.canonicalizeRemovalPath(directory),
    );
    if (
      additions.some((addition) =>
        removals.some((removal) => samePath(addition.path, removal)))
    ) {
      throw new Error("The same directory cannot be added and removed together");
    }

    let next = current.filter(
      (directory) => !removals.some((removal) => samePath(directory.path, removal)),
    );
    const globalRoots = [...this.productRoots(), ...this.directories];
    for (const addition of additions) {
      const existing = next.find((directory) => samePath(directory.path, addition.path));
      if (existing?.access === addition.access) continue;
      if (existing) {
        next = next.filter((directory) => !samePath(directory.path, addition.path));
      }
      if (globalRoots.some((root) => grantCovers(root, addition))) continue;
      if (next.some((directory) => grantCovers(directory, addition))) continue;
      next = [
        ...next.filter(
          (directory) =>
            !grantCovers(addition, directory),
        ),
        addition,
      ];
    }
    if (next.length > MAX_DIRECTORIES) {
      throw new Error(`No more than ${MAX_DIRECTORIES} per-chat trusted directories can be added`);
    }
    return {
      next,
      added: next.filter(
        (directory) =>
          !current.some(
            (existing) =>
              samePath(existing.path, directory.path) && existing.access === directory.access,
          ),
      ),
      removed: current.filter(
        (directory) =>
          !next.some((remaining) => samePath(remaining.path, directory.path)),
      ),
    };
  }

  /** Return readable canonical roots, including the workspace, artifacts, and installed skills. */
  readRoots(): string[] {
    return this.rootsFor([], "read");
  }

  /** Return writable canonical roots, always including the shared workspace and artifacts. */
  writeRoots(): string[] {
    return this.rootsFor([], "write");
  }

  private rootsFor(
    chatDirectories: readonly TrustedDirectoryGrant[],
    access: "read" | "write",
    includeImplicitTooling = true,
  ): string[] {
    const grants: TrustedDirectoryGrant[] = [
      ...this.productRoots(includeImplicitTooling),
      ...this.directories,
      ...chatDirectories,
    ];
    return grants.flatMap((directory) => {
      if (access === "write" && directory.access !== "read-write") return [];
      if (!isAbsolute(directory.path)) return [];
      try {
        const canonical = realpathSync(directory.path);
        return statSync(canonical).isDirectory() ? [canonical] : [];
      } catch {
        return [];
      }
    });
  }

  private productRoots(includeImplicitTooling = true): TrustedDirectoryGrant[] {
    return [
      ...this.fixedProductRoots(),
      ...(includeImplicitTooling ? this.implicitToolingRoots() : []),
    ];
  }

  /**
   * Machine-level Promi discovery (`~/.well-known/promi`) is readable by default so skills and
   * references shipped by organization-managed plugins can be followed. It is a default rather than
   * a fixed root: a user grant on the same path still applies, including read-write. A root that
   * would expose the profile itself, as with a scratch `PROMI_PROFILE_HOME`, is never granted.
   */
  private pluginDiscoveryRoots(): TrustedDirectoryGrant[] {
    const profileRoot = canonicalRoot(this.paths.root);
    return this.paths.agentPluginRoots.flatMap((path) => {
      const root = canonicalRoot(path);
      return isWithin(root, profileRoot) || isWithin(profileRoot, root)
        ? []
        : [{ path: root, access: "read" as const }];
    });
  }

  private fixedProductRoots(): TrustedDirectoryGrant[] {
    const roots: TrustedDirectoryGrant[] = [
      { path: canonicalRoot(this.paths.workspaceDir), access: "read-write" },
      { path: canonicalRoot(this.paths.artifactsDir), access: "read-write" },
      { path: canonicalRoot(this.paths.stateDir), access: "read-write" },
      { path: canonicalRoot(this.paths.skillsDir), access: "read" },
      { path: canonicalRoot(this.paths.sharedAgentsDir), access: "read" },
      { path: canonicalRoot(this.paths.runtimeInstancesDir), access: "read" },
      // Installed local plugin copies, so the model can follow their skills and references.
      { path: canonicalRoot(this.paths.managedPluginsDir), access: "read" },
    ];
    const uploads = this.uploads?.readableRoot();
    if (uploads) roots.push({ path: uploads, access: "read" });
    const systemTemp = canonicalRoot(SYSTEM_TEMP_DIRECTORY);
    const profileRoot = canonicalRoot(this.paths.root);
    if (!isWithin(systemTemp, profileRoot)) {
      roots.push({ path: systemTemp, access: "read-write" });
    }
    return roots;
  }

  private implicitToolingRoots(): TrustedDirectoryGrant[] {
    const seen = new Set<string>();
    const roots: TrustedDirectoryGrant[] = [];
    for (const path of [
      ...this.pluginDiscoveryRoots().map((root) => root.path),
      ...this.implicitToolingDirectories,
    ]) {
      try {
        const canonical = realpathSync(path);
        if (!statSync(canonical).isDirectory()) continue;
        const key = process.platform === "win32" ? canonical.toLocaleLowerCase() : canonical;
        if (seen.has(key)) continue;
        seen.add(key);
        roots.push({ path: canonical, access: "read" });
      } catch {
        // PATH entries can be stale or created after startup. Ignore them until they exist.
      }
    }
    return roots;
  }

  /** Resolve an existing model-supplied path and reject symlink or traversal escapes. */
  resolveTrustedPath(input: string, access: "read" | "write" = "read"): string {
    return this.resolveTrustedPathFor(input, [], access);
  }

  private resolveTrustedPathFor(
    input: string,
    chatDirectories: readonly TrustedDirectoryGrant[],
    access: "read" | "write",
    cwd = this.paths.workspaceDir,
  ): string {
    const expanded = expandHomePath(input, this.paths.home);
    const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
    let canonical: string;
    try {
      canonical = realpathSync(absolute);
    } catch {
      throw new Error(`Path does not exist: ${input}`);
    }
    if (this.readUpload(absolute, canonical, access)) return canonical;
    if (!this.rootsFor(chatDirectories, access).some((root) => isWithin(root, canonical))) {
      throw new Error(
        access === "write"
          ? `Path is not writable: ${input}`
          : `Path is outside the trusted directories: ${input}`,
      );
    }
    return canonical;
  }

  private readUpload(requested: string, canonical: string, access: "read" | "write"): boolean {
    const uploads = this.uploads;
    if (!uploads || (!uploads.protects(requested) && !uploads.protects(canonical))) return false;
    // Sharing the namespace does not authorize aliases or its private index.
    const root = uploads.readableRoot();
    if (access === "read" && root && requested === canonical && isWithin(root, canonical)) return true;
    throw new Error("This upload path is not available to this operation.");
  }

  private resolveWritablePathFor(
    input: string,
    chatDirectories: readonly TrustedDirectoryGrant[],
    cwd = this.paths.workspaceDir,
  ): string {
    const expanded = expandHomePath(input, this.paths.home);
    const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
    let ancestor = absolute;
    let canonicalAncestor: string;
    while (true) {
      try {
        canonicalAncestor = realpathSync(ancestor);
        break;
      } catch {
        const parent = dirname(ancestor);
        if (parent === ancestor) throw new Error(`Path does not exist: ${input}`);
        ancestor = parent;
      }
    }
    if (!this.rootsFor(chatDirectories, "write").some((root) => isWithin(root, canonicalAncestor))) {
      throw new Error(`Path is not writable: ${input}`);
    }
    const target = resolve(canonicalAncestor, relative(ancestor, absolute));
    if (this.uploads?.protects(absolute) || this.uploads?.protects(target)) throw new Error("This upload path is not writable.");
    return target;
  }

  /** Resolve an existing directory for confirmation without changing trust. */
  canonicalizeDirectory(input: string): string {
    const absolute = this.expandAbsolute(input);
    let canonical: string;
    try {
      canonical = realpathSync(absolute);
    } catch {
      throw new Error(`Directory does not exist: ${input}`);
    }
    if (!statSync(canonical).isDirectory()) throw new Error(`Path is not a directory: ${input}`);
    return canonical;
  }

  /** Resolve a removable grant, retaining deleted absolute paths. */
  canonicalizeRemovalPath(input: string): string {
    const absolute = this.expandAbsolute(input);
    try {
      return realpathSync(absolute);
    } catch {
      return absolute;
    }
  }

  private expandAbsolute(input: string): string {
    const expanded = expandHomePath(input.trim(), this.paths.home);
    if (!isAbsolute(expanded)) throw new Error("Trusted directory paths must be absolute");
    return resolve(expanded);
  }

  private load(): void {
    const path = this.paths.trustedDirectoriesFile;
    const file = readSettingsJson(path);
    this.directories = [];
    this.unreadableFile = undefined;
    if (file.kind === "missing") return;
    if (file.kind === "unreadable") {
      this.unreadableFile = unreadableSettingsFile("trusted-directories", path, file.message);
      return;
    }
    // A newer Promi's grants are refused, never dropped and overwritten on the next change.
    refuseNewerStore(file.value, STORE_VERSION, path);
    const parsed = storedTrustedDirectoriesSchema.safeParse(file.value);
    if (parsed.success) {
      this.directories = this.normalizeStored(parsed.data.directories);
      return;
    }
    const previous = previousTrustedDirectoriesSchema.safeParse(file.value);
    if (previous.success) {
      this.directories = this.normalizeStored(
        previous.data.directories.map((directory) => ({ path: directory, access: "read-write" })),
      );
      return;
    }
    this.unreadableFile = unreadableSettingsFile(
      "trusted-directories",
      path,
      "Its contents are not a list of trusted folders.",
    );
  }

  private normalizeStored(
    directories: readonly TrustedDirectoryGrant[],
  ): TrustedDirectoryGrant[] {
    const normalized: TrustedDirectoryGrant[] = [];
    for (const directory of directories) {
      if (!isAbsolute(directory.path)) continue;
      let path = resolve(directory.path);
      try {
        path = realpathSync(path);
      } catch {
        // Keep deleted grants removable without making the whole store unreadable.
      }
      if (this.fixedProductRoots().some((root) => samePath(root.path, path))) continue;
      const existing = normalized.findIndex((candidate) => samePath(candidate.path, path));
      const grant = { path, access: directory.access };
      if (existing >= 0) normalized[existing] = grant;
      else normalized.push(grant);
    }
    return normalized;
  }

  private write(): void {
    writeSettingsFileDurably(
      this.paths.trustedDirectoriesFile,
      `${JSON.stringify({ version: STORE_VERSION, directories: this.directories }, null, 2)}\n`,
    );
  }

  private publish(): void {
    for (const listener of this.listeners) listener();
  }
}

const HOME_TOOLING_CAPSULES = new Set([".local", ".cargo", ".rustup", ".bun", ".pyenv"]);

/**
 * Convert launch-time PATH entries into stable read-only tooling roots.
 *
 * Exact PATH directories are enough for standalone binaries. User-local package managers commonly
 * expose symlinks or wrappers whose runtimes live beside the bin directory, so known layouts are
 * promoted to the smallest useful toolchain capsule. Missing entries remain candidates so a
 * directory created later in the same process lifetime becomes visible automatically.
 */
export function deriveImplicitToolingDirectories(home: string, pathValue: string | undefined): string[] {
  if (!pathValue) return [];
  const normalizedHome = resolve(home);
  const candidates: string[] = [];

  for (const entry of pathValue.split(delimiter)) {
    if (!entry || !isAbsolute(entry)) continue;
    const path = resolve(entry);
    const candidate = isWithin(normalizedHome, path)
      ? promoteHomeToolingDirectory(normalizedHome, path)
      : path;
    addCoveredRoot(candidates, candidate);
    if (samePath(candidate, join(normalizedHome, ".cargo"))) {
      addCoveredRoot(candidates, join(normalizedHome, ".rustup"));
    }
  }
  return candidates;
}

function promoteHomeToolingDirectory(home: string, path: string): string {
  const parts = relative(home, path).split(sep).filter(Boolean);
  const first = parts[0];
  if (first && HOME_TOOLING_CAPSULES.has(first)) return join(home, first);
  if (first === ".nvm" && parts[1] === "versions" && parts[2] === "node" && parts[3]) {
    return join(home, ".nvm", "versions", "node", parts[3]);
  }
  return path;
}

function addCoveredRoot(roots: string[], candidate: string): void {
  if (roots.some((root) => isWithin(root, candidate))) return;
  for (let index = roots.length - 1; index >= 0; index -= 1) {
    const root = roots[index];
    if (root && isWithin(candidate, root)) roots.splice(index, 1);
  }
  roots.push(candidate);
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32"
    ? resolve(left).toLocaleLowerCase() === resolve(right).toLocaleLowerCase()
    : resolve(left) === resolve(right);
}

/** Expand `~` or a leading `~/` to the home directory; other paths are returned unchanged. */
export function expandHomePath(input: string, home: string): string {
  if (input === "~") return home;
  return /^~[\\/]/.test(input) ? resolve(home, input.slice(2)) : input;
}

function canonicalRoot(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

function grantCovers(
  existing: TrustedDirectoryGrant,
  candidate: TrustedDirectoryGrant,
): boolean {
  return (
    isWithin(existing.path, candidate.path) &&
    (existing.access === "read-write" || candidate.access === "read")
  );
}
