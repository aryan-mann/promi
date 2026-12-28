import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, type BigIntStats } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
// Type-only imports: the distribution build config loads this file without the protocol package.
import type { DiscoveredAgentPlugin } from "./manifest.js";

export const nativeDeclarationSchema = z.object({
  contract: z.literal(1),
  entry: z.string().regex(/^\.\/com\.promi\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.mjs$/u),
  hostTools: z.array(z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/u)).max(100).optional(),
  /** Model provider ids this plugin may register with registerNativePluginProviders(). */
  providers: z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u)).max(32).optional(),
}).strict();
export type NativeDeclaration = z.infer<typeof nativeDeclarationSchema>;
export function digest(value: string): string { return createHash("sha256").update(value).digest("hex"); }

export function nativeSourceIdentity(plugin: string, root: string, content: string): string {
  return `native:${digest(JSON.stringify([plugin, root, content]))}`;
}

/** Bounded source-only inventory. Content approval and filesystem incarnation are
 * separate: restored identical bytes must not revive an in-flight source lease.
 * No data stores, credentials, imports or dependencies are opened here. */
export function sourceInventory(root: string, options: SourceInventoryOptions = {}): { digest: string; incarnation: string } {
  const { digest, incarnation } = walkSource(root, options, true);
  return { digest: digest!, incarnation };
}

/** Change times are trusted only when older than this; it must exceed filesystem timestamp
 * granularity and coarse-clock lag. A backwards wall-clock step larger than it is unsupported. */
const RACY_STAMP_NS = 2_000_000_000n;
const verifiedInventories = new Map<string, { readonly incarnation: string; readonly digest: string; readonly verifiedAtNs: bigint }>();

/**
 * Same result as sourceInventory for hot-path rechecks, reading contents only when the stat
 * identity changed. Like Git's racily-clean rule, a cached digest is trusted only once every
 * recorded change time is safely older than the verification that produced it: a rewrite in
 * the same timestamp tick, which can leave an identical stamp, is always hashed again.
 */
export function currentSourceInventory(root: string, options: SourceInventoryOptions = {},
  now: () => bigint = () => BigInt(Date.now()) * 1_000_000n): { digest: string; incarnation: string } {
  const key = JSON.stringify([root, [...(options.skip ?? [])].sort(), options.recordSymlinks === true]);
  const stamps = walkSource(root, options, false), verified = verifiedInventories.get(key);
  if (verified && verified.incarnation === stamps.incarnation && stamps.newestChangeNs < verified.verifiedAtNs - RACY_STAMP_NS) {
    return { digest: verified.digest, incarnation: verified.incarnation };
  }
  const verifiedAtNs = now(), inventory = sourceInventory(root, options);
  verifiedInventories.delete(key);
  if (verifiedInventories.size >= 256) verifiedInventories.delete(verifiedInventories.keys().next().value!);
  verifiedInventories.set(key, { ...inventory, verifiedAtNs });
  return inventory;
}

function walkSource(root: string, options: SourceInventoryOptions, content: boolean): { digest?: string; incarnation: string; newestChangeNs: bigint } {
  const skip = new Set([".git", ...(options.skip ?? [])]);
  const hash = createHash("sha256"), identity = createHash("sha256");
  let count = 0, bytes = 0, directories = 0, newestChangeNs = 0n;
  const stamp = (path: string, stat: BigIntStats) => {
    if (stat.ctimeNs > newestChangeNs) newestChangeNs = stat.ctimeNs;
    if (stat.mtimeNs > newestChangeNs) newestChangeNs = stat.mtimeNs;
    return JSON.stringify([
      relative(root, path).split(sep).join("/"), String(stat.dev), String(stat.ino), String(stat.mode),
      String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs),
    ]);
  };
  function walk(dir: string, depth = 0): void {
    if (depth > 32 || ++directories > 2000) throw new Error("Native source directory inventory exceeds limits");
    const before = lstatSync(dir, { bigint: true });
    if (!before.isDirectory() || before.isSymbolicLink()) throw new Error("Native source copies may not contain symlinks");
    const directoryStamp = stamp(dir, before); identity.update(directoryStamp);
    for (const name of readdirSync(dir).sort()) {
      if (skip.has(name)) continue;
      const path = join(dir, name), stat = lstatSync(path, { bigint: true });
      if (stat.isSymbolicLink()) {
        if (!options.recordSymlinks) throw new Error("Native source copies may not contain symlinks");
        // Recorded by target text and never followed.
        if (++count > 2000) throw new Error("Native source inventory exceeds limits or contains a nonregular file");
        const key = relative(root, path).split(sep).join("/");
        if (content) hash.update(JSON.stringify([key, "symlink", readlinkSync(path)]));
        identity.update(stamp(path, stat));
        continue;
      }
      if (stat.isDirectory()) { walk(path, depth + 1); continue; }
      if (!stat.isFile() || ++count > 2000 || (bytes += Number(stat.size)) > 50 * 1024 * 1024) throw new Error("Native source inventory exceeds limits or contains a nonregular file");
      const original = stamp(path, stat);
      if (content) {
        const data = readFileSync(path);
        if (data.byteLength !== Number(stat.size) || stamp(path, lstatSync(path, { bigint: true })) !== original) throw new Error("Native source changed during inventory");
        const key = relative(root, path).split(sep).join("/");
        hash.update(JSON.stringify([key, data.byteLength])); hash.update(data);
      }
      identity.update(original);
    }
    if (stamp(dir, lstatSync(dir, { bigint: true })) !== directoryStamp) throw new Error("Native source changed during inventory");
  }
  walk(root);
  return { ...(content ? { digest: hash.digest("hex") } : {}), incarnation: identity.digest("hex"), newestChangeNs };
}
export interface SourceInventoryOptions {
  /** Directory or file names skipped wherever they appear (`.git` always is). */
  readonly skip?: readonly string[];
  /** Record symlinks by their target text instead of refusing them. */
  readonly recordSymlinks?: boolean;
}
/** Exact content identity remains stable for existing approval receipts. */
export function sourceDigest(root: string): string { return sourceInventory(root).digest; }

/** Code a plugin runs: a native entry, or an unmodified Pi provider package (`piPackage`). */
export interface NativeCode { declaration?: NativeDeclaration; piPackage?: string; problem?: string }

export function nativeCode(plugin: DiscoveredAgentPlugin, options: { agentDir?: string } = {}): NativeCode {
  const raw: unknown = JSON.parse(readFileSync(join(plugin.root, "plugin.json"), "utf8"));
  const manifest = z.object({ extensions: z.record(z.string(), z.unknown()).optional() }).passthrough().parse(raw);
  const block = z.record(z.string(), z.unknown()).parse(manifest.extensions?.["com.promi"] ?? {});
  if (block.native !== undefined) {
    if (plugin.definition.configuration?.target) return { problem: "Native plugins must read host.settings(); legacy configuration targets need an author port" };
    const parsed = nativeDeclarationSchema.safeParse(block.native);
    if (!parsed.success) return { problem: "Invalid native contract declaration; no code or resources activated" };
    if (block.package !== undefined) return { problem: "Choose native or legacy package, not both; legacy package loading is unsupported" };
    const entry = join(plugin.root, parsed.data.entry);
    try {
      const canonical = realpathSync(entry), root = realpathSync(plugin.root);
      if (!canonical.startsWith(root + sep) || canonical !== entry || !lstatSync(entry).isFile()) throw new Error("entry escapes source");
    } catch { return { problem: "Native entry must be a contained, symlink-free regular .mjs file" }; }
    return { declaration: parsed.data };
  }
  if (block.package !== undefined || plugin.definition.package !== undefined) return piPackageCode(plugin, options.agentDir);
  if (plugin.composerActions.length || plugin.speechOutputs.length || plugin.computerProviders?.length) return { problem: "Host-action contributions require a native implementation" };
  return {};
}

const LEGACY = "Unsupported legacy1.4-code plugin: its author must port to public Durable 1.5 defineExtension/defineTool APIs. No code or resources activated.";

/**
 * A plugin whose `com.promi.package` is a Pi package runs it through the Pi provider compatibility
 * layer (`loadPiProviderPackage`): providers and commands only. A local package lives in the
 * plugin's `com.promi/` folder; a `git:` package must already be checked out where Pi keeps them,
 * `<agent dir>/git/<host>/<path>`, at the pinned commit. Promi never clones or installs it.
 */
function piPackageCode(plugin: DiscoveredAgentPlugin, agentDir: string | undefined): NativeCode {
  const declared = plugin.definition.package;
  if (declared === undefined) return { problem: LEGACY };
  if (plugin.definition.configuration?.target) return { problem: `${LEGACY} Pi packages with legacy configuration targets aren't supported.` };
  if (plugin.composerActions.length || plugin.speechOutputs.length || plugin.computerProviders?.length) return { problem: "Host-action contributions require a native implementation" };
  const source = typeof declared === "string" ? declared : declared.source;
  let dir: string;
  if (isAbsolute(source)) dir = source;
  else if (source.startsWith("git:")) {
    const git = parseGitSource(source);
    if (!git) return { problem: `Pi package source ${source} isn't a recognized git: source` };
    if (!agentDir) return { problem: "Pi git packages need the profile agent folder" };
    dir = join(agentDir, "git", git.host, ...git.path.split("/"));
    if (!existsSync(join(dir, "package.json"))) {
      return { problem: `Pi package ${git.host}/${git.path} isn't installed. Check it out at ${dir}${git.ref ? ` (commit ${git.ref})` : ""} and install its dependencies; Promi doesn't install packages.` };
    }
    const head = gitHead(dir);
    if (git.ref && head && !head.startsWith(git.ref) && !git.ref.startsWith(head)) {
      return { problem: `Pi package ${git.host}/${git.path} is checked out at ${head.slice(0, 12)}, but the plugin pins ${git.ref.slice(0, 12)}` };
    }
  } else return { problem: `${LEGACY} Only local and git: Pi packages can load; ${source.split(":")[0]} sources aren't supported.` };
  try {
    const canonical = realpathSync(dir);
    if (canonical.split(sep).includes("node_modules")) return { problem: "Pi packages under node_modules can't load: Node won't strip their TypeScript" };
    if (!lstatSync(join(canonical, "package.json")).isFile()) throw new Error();
    return { declaration: { contract: 1, entry: "./com.promi/pi-package.mjs" }, piPackage: canonical };
  } catch { return { problem: "Pi package folder or its package.json is unavailable" }; }
}

/** `git:git@github.com:owner/repo@ref`, `git:https://github.com/owner/repo.git@ref`, or without `@ref`. */
export function parseGitSource(source: string): { host: string; path: string; ref?: string } | undefined {
  const match = /^git:(?:(?:https?|ssh|git):\/\/)?(?:[^@/:]+@)?([A-Za-z0-9.-]+)(?::\d+)?[:/]([A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)+)(?:@([A-Za-z0-9._\/-]+))?$/u.exec(source);
  if (!match) return undefined;
  const path = match[2]!.replace(/\.git$/u, "");
  if (path.split("/").some(part => part === "." || part === "..")) return undefined;
  return { host: match[1]!.toLowerCase(), path, ...(match[3] ? { ref: match[3] } : {}) };
}

/** The checked-out commit, read from `.git` without running git. */
function gitHead(dir: string): string | undefined {
  try {
    const head = readFileSync(join(dir, ".git", "HEAD"), "utf8").trim();
    if (/^[0-9a-f]{40}$/u.test(head)) return head;
    const ref = /^ref: (refs\/[A-Za-z0-9._\/-]+)$/u.exec(head)?.[1];
    if (!ref) return undefined;
    const loose = join(dir, ".git", ...ref.split("/"));
    if (existsSync(loose)) return readFileSync(loose, "utf8").trim();
    const packed = readFileSync(join(dir, ".git", "packed-refs"), "utf8").split("\n").find(line => line.endsWith(" " + ref));
    return packed?.split(" ")[0];
  } catch { return undefined; }
}
