import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { NativePluginSource } from "./contract.js";

/** Direct Settings actions authorize their own request. A deferred chat toggle must
 * additionally match the source reviewed before the prompt, never just the plugin id. */
export const settingsPluginActivation = new AsyncLocalStorage<string | { plugin: string; identity: string }>();
/** Process-local exact consent follows only the approved asynchronous lifecycle operation. */
export const chatApprovedPluginCode = new AsyncLocalStorage<{ plugin: string; digest: string; used: boolean }>();

/** Plugin code the person approved, saved per profile so restarts load it without asking.
 * Keyed by plugin and bound to its exact folder and content digest: changed code needs
 * approval again. Only the latest approval per plugin is kept. */
export class PluginCodeApprovals {
  private readonly approved = new Map<string, { root: string; digest: string }>();
  constructor(private readonly file: string) {
    try {
      const value = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; plugins?: unknown };
      if (value.version !== 1 || !value.plugins || typeof value.plugins !== "object") return;
      for (const [plugin, entry] of Object.entries(value.plugins as Record<string, unknown>)) {
        const { root, digest } = (entry ?? {}) as { root?: unknown; digest?: unknown };
        if (typeof root === "string" && typeof digest === "string") this.approved.set(plugin, { root, digest });
      }
    } catch { /* Missing or unreadable: nothing is approved yet. */ }
  }
  has(source: Pick<NativePluginSource, "plugin" | "root" | "digest">): boolean {
    const entry = this.approved.get(source.plugin); return entry?.root === source.root && entry.digest === source.digest;
  }
  add(source: Pick<NativePluginSource, "plugin" | "root" | "digest">): void {
    if (this.has(source)) return;
    const previous = this.approved.get(source.plugin);
    this.approved.set(source.plugin, { root: source.root, digest: source.digest });
    try { this.save(); }
    catch (error) {
      if (previous) this.approved.set(source.plugin, previous);
      else this.approved.delete(source.plugin);
      throw error;
    }
  }
  revoke(plugin: string): void { if (this.approved.delete(plugin)) this.save(); }
  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ version: 1, plugins: Object.fromEntries(this.approved) }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}

const liveApprovals = new Set<PluginCodeApprovals>();
/** Turning a plugin off in Settings drops its saved approval; turning it on again approves afresh. */
export function revokeSettingsPluginApproval(plugin: string): void { for (const approvals of liveApprovals) approvals.revoke(plugin); }

/** Node-code consent. Approval comes from the person's own action, never a prompt: turning
 * the plugin on in Settings, approving it in the chat that asked to load it, or an earlier
 * saved approval of the exact same code. Anything else stays off until turned on. */
export function createNativeApplicationCodeConsent(o: { approvals: PluginCodeApprovals; ready(): boolean; signal: AbortSignal }) {
  liveApprovals.add(o.approvals);
  o.signal.addEventListener("abort", () => liveApprovals.delete(o.approvals), { once: true });
  return (source: NativePluginSource, stage?: (commit: () => void) => void): boolean => {
    if (o.signal.aborted || !o.ready()) return false;
    const accept = () => {
      const save = () => { o.signal.throwIfAborted(); o.approvals.add(source); };
      if (stage) stage(save); else save();
      return true;
    };
    const toggle = settingsPluginActivation.getStore();
    if (toggle === source.plugin || (typeof toggle === "object" && toggle.plugin === source.plugin && toggle.identity === source.identity)) return accept();
    const managed = chatApprovedPluginCode.getStore();
    if (managed && !managed.used && managed.plugin === source.plugin && managed.digest === source.digest) { managed.used = true; return accept(); }
    return o.approvals.has(source);
  };
}
