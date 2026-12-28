import { parseVaultReference, vaultKeyHostAllowed } from '@promi/protocol';
import { NativePluginManager } from '../system/plugins/manager.js';
import type { NativePluginInvocation, NativePluginSource } from '../system/plugins/contract.js';
import type { CredentialVault, VaultBoundUse } from './store.js';
import type { PrivateSlotOperation, PrivateSlotScope } from './private-slots.js';
import type { PrivateSourceProof } from './private-publication-proof.js';
import { PluginProxyHttp, assertProxyAuth, type PluginProxyAuth } from './plugin-proxy-http.js';
import { reflected } from './secret-reflection.js';

export interface PrivatePluginSelection { readonly signal: AbortSignal; assertCurrent(): void }
interface Grant {
  source: NativePluginSource; binding: ReturnType<NativePluginManager['credentialBinding']>;
  reference: string; controller: AbortController; selection: PrivatePluginSelection;
}
export interface PluginPrivateOpen {
  invocation: NativePluginInvocation;
  /** Where the proxy puts the key, as the manifest declares. */
  proxy: PluginProxyAuth;
  selection: PrivatePluginSelection;
}
export interface PluginPrivateOperation extends PrivateSlotOperation {
  /** Core-only; never in NativePluginHost, JSON, plugin settings or tool arguments. */
  withSecret<T>(run: (value: string) => T | Promise<T>): Promise<T>;
  assertSafe(value: unknown): Promise<void>;
}
const denied = () => new Error('Private plugin authority unavailable or revoked');

/** The actual source owner. Selection handles are nominal WeakMap entries and carry no
 * value/reference getter. Only actual manager/Vault captures issue publication sources.
 * A plugin's key is used only through the keyed proxy (`host.credentialFetch`), which enforces
 * the key's hosts; there are no per-plugin host policies, environment keys or dialogs.
 * There is no public permission to register arbitrary proofs or recovered used operations. */
export class NativePluginPrivateCredentials {
  private readonly grants = new Map<string, Grant>();
  private readonly handles = new WeakMap<PrivatePluginSelection, Grant>();
  private readonly active = new Set<AbortController>();
  private closed = false;
  private readonly proxyHttp: PluginProxyHttp;
  constructor(private readonly options: { plugins: NativePluginManager; vault: CredentialVault; proxy?: PluginProxyHttp }) {
    if (!(options.plugins instanceof NativePluginManager)) throw denied();
    this.proxyHttp = options.proxy ?? new PluginProxyHttp();
  }
  private current(source: NativePluginSource): void {
    if (this.closed || this.options.plugins.source(source.plugin) !== source || !this.options.plugins.isEnabled(source.plugin)) throw denied();
  }
  private binding(source: NativePluginSource) {
    this.current(source); const binding = this.options.plugins.credentialBinding(source.plugin, 'apiKey');
    if (binding.source !== source.identity || binding.revision !== source.revision) throw denied();
    return binding;
  }
  /** Passive state of the source's saved `apiKey` selection. Never selects, decrypts, renews
   * a lease or contacts a provider. */
  async keyStatus(source: NativePluginSource): Promise<'ready' | 'not-configured' | 'locked' | 'approval-required' | 'missing-hosts' | 'unavailable'> {
    try {
      const binding = this.binding(source);
      const remembered = this.grants.get(binding.approvalContext);
      if (remembered) this.sameBinding(remembered);
      const reference = remembered?.reference ?? binding.reference;
      if (!reference) return 'not-configured';
      const status = await this.options.vault.checkBinding(binding.consumer, reference);
      const current = this.binding(source);
      if (current.approvalContext !== binding.approvalContext || current.reference !== binding.reference || current.endpoint !== binding.endpoint) return 'unavailable';
      if (status !== 'ready') return status;
      // The Vault must fulfil what the plugin declared it needs: every host, on the key itself.
      const key = parseVaultReference(reference);
      const entry = (await this.options.vault.list()).entries.find(candidate => candidate.key === key);
      if (!entry) return 'unavailable';
      return binding.hosts.every(host => vaultKeyHostAllowed(entry.hosts, host)) ? 'ready' : 'missing-hosts';
    } catch { return 'unavailable'; }
  }
  private sameBinding(g: Grant): void {
    this.current(g.source); g.controller.signal.throwIfAborted();
    const now = this.binding(g.source);
    if (now.approvalContext !== g.binding.approvalContext || now.reference !== g.binding.reference || now.endpoint !== g.binding.endpoint || this.grants.get(now.approvalContext) !== g) throw denied();
  }
  private remember(source: NativePluginSource, binding: Grant['binding'], reference: string): PrivatePluginSelection {
    const old = this.grants.get(binding.approvalContext);
    if (old && old.source === source && old.reference === reference && !old.controller.signal.aborted) { this.sameBinding(old); return old.selection; }
    old?.controller.abort();
    const controller = new AbortController();
    let grant: Grant | undefined;
    const selection = Object.freeze({ signal: controller.signal, assertCurrent: () => { if (!grant) throw denied(); this.sameBinding(grant); } });
    grant = { source, binding, reference, controller, selection };
    this.grants.set(binding.approvalContext, grant); this.handles.set(selection, grant);
    selection.assertCurrent(); return selection;
  }
  /** The key the person already chose and approved in the plugin's settings. Never opens a
   * dialog, updates config or falls back to another key. */
  async select(inv: NativePluginInvocation): Promise<PrivatePluginSelection> {
    inv.assertCurrent();
    const taskSignal = this.activeSignal(inv), binding = this.binding(inv.source);
    const original = this.options.plugins.captureSource(inv.source);
    const signal = AbortSignal.any([original.signal, taskSignal]);
    const check = () => { inv.assertCurrent(); original.assertCurrent(); signal.throwIfAborted(); const now = this.binding(inv.source); if (now.approvalContext !== binding.approvalContext || now.reference !== binding.reference || now.endpoint !== binding.endpoint) throw denied(); };
    try {
      check(); const existing = this.grants.get(binding.approvalContext);
      const reference = existing?.reference ?? binding.reference;
      if (reference) {
        if (existing) this.sameBinding(existing);
        const state = await this.options.vault.checkBinding(binding.consumer, reference); check();
        if (state === 'ready') return existing?.selection ?? this.remember(inv.source, binding, reference);
      }
      throw denied();
    } finally { original.dispose(); }
  }
  /** Parent must install the SAME native authority's assertTask callback, not supply IDs
   * or a shadow owner. Selection UI cancellation is bounded by that actual task signal. */
  private taskSignal?: (invocation: NativePluginInvocation) => AbortSignal;
  bindTaskSignal(assertTask: (invocation: NativePluginInvocation) => AbortSignal): void {
    if (this.taskSignal) throw denied(); this.taskSignal = assertTask;
  }
  private activeSignal(inv: NativePluginInvocation): AbortSignal { if (!this.taskSignal) throw denied(); return this.taskSignal(inv); }

  /** Called only by private-slots' real issuing function. Pin every source synchronously
   * before the first await; never reconstruct source or first-use authority after a wait. */
  async capture(input: PluginPrivateOpen, scope: PrivateSlotScope): Promise<{ operation: PluginPrivateOperation; publication?: PrivateSourceProof; takePublication(): void }> {
    const inv = input.invocation;
    inv.assertCurrent(); this.current(inv.source);
    if (!input.selection || !input.proxy) throw denied();
    const proxy = Object.freeze({ ...input.proxy });
    try { assertProxyAuth(proxy); } catch { throw denied(); }
    const selection = input.selection, grant = this.handles.get(selection);
    // Pin the binding BEFORE any await; a revoked, locked or deleted key never falls back.
    const binding = this.binding(inv.source);
    if (!grant || grant.source !== inv.source || grant.binding.approvalContext !== binding.approvalContext) throw denied();
    const taskSignal = this.activeSignal(inv);
    const source = this.options.plugins.captureSource(inv.source), controller = new AbortController();
    this.active.add(controller);
    const signal = AbortSignal.any([controller.signal, source.signal, taskSignal, ...(scope.signal ? [scope.signal] : [])]);
    let use: VaultBoundUse | undefined, publication: PrivateSourceProof | undefined, transferred = false, disposed = false;
    const check = () => {
      if (disposed) throw denied(); signal.throwIfAborted(); scope.assertCurrent?.(); inv.assertCurrent(); source.assertCurrent();
      const now = this.binding(inv.source); if (now.approvalContext !== binding.approvalContext || now.reference !== binding.reference || now.endpoint !== binding.endpoint) throw denied();
      this.sameBinding(grant); use?.assertCurrent();
    };
    const dispose = () => {
      if (disposed) return; disposed = true; this.active.delete(controller); signal.removeEventListener('abort', dispose);
      use?.signal.removeEventListener('abort', dispose); use?.dispose(); controller.abort();
      if (!transferred) { publication?.dispose(); source.dispose(); }
    };
    signal.addEventListener('abort', dispose, { once: true });
    try {
      check();
      if (typeof scope.beforeUse !== 'function') throw denied();
      await scope.beforeUse(); check();
      use = await this.options.vault.acquireBoundUse(grant.binding.consumer, grant.reference, { signal });
      if (disposed) { use.dispose(); throw denied(); }
      use.signal.addEventListener('abort', dispose, { once: true }); check();
      if (scope.publication) {
        const originals = [source, use.borrowSourceProof(), observeGrantSource(grant.controller.signal)];
        publication = combinePluginSources(originals); publication.assertCurrent();
        // Ownership moves only when the SAME genuine operation's brand is consumed by
        // NativePrivateAuthority, not merely because this factory returned a shape.
      }
      const originalUse = use;
      const operation: PluginPrivateOperation = Object.freeze({ signal: use.signal,
        fetch: this.proxyHttp.createFetch({ needs: binding.hosts, auth: proxy }, originalUse, signal, check),
        assertCurrent: check, assertFresh: async () => { check(); await originalUse.assertFresh(); check(); }, dispose,
        withSecret: async <T>(run: (value: string) => T | Promise<T>) => { check(); const result = await originalUse.withSecret(run); check(); return result; },
        assertSafe: async (value: unknown) => { check(); await originalUse.withSecret(secret => assertPrivateValueAbsent(value, secret)); check(); },
      });
      return { operation, ...(publication ? { publication } : {}), takePublication() { if (!publication || transferred || disposed) throw denied(); transferred = true; } };
    } catch { transferred = false; dispose(); throw denied(); }
  }
  forgetSource(source: NativePluginSource): void { for (const [key, grant] of this.grants) if (grant.source === source) { grant.controller.abort(); this.grants.delete(key); } }
  close(): void { this.closed = true; for (const grant of this.grants.values()) grant.controller.abort(); this.grants.clear(); for (const active of this.active) active.abort(); this.active.clear(); }
}

/** Throws when a private result would echo the key back. */
function assertPrivateValueAbsent(value: unknown, secret: string): void {
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { throw new Error('Private result is not serializable'); }
  if (text !== undefined && reflected(text, secret)) throw new Error('Private result withheld');
}

function observeGrantSource(original: AbortSignal): PrivateSourceProof {
  const controller = new AbortController();
  const dispose = () => { original.removeEventListener('abort', dispose); controller.abort(); };
  const check = () => { try { original.throwIfAborted(); controller.signal.throwIfAborted(); } catch { dispose(); throw denied(); } };
  original.addEventListener('abort', dispose, { once: true }); check();
  return Object.freeze({ signal: controller.signal, assertCurrent: check, assertFresh: async () => check(), dispose });
}

/** Separate lexical environment: ORIGINAL source-only observations, no task, invocation,
 * Models, use/fetch, selection broker or decrypted credential retained by delayed publish. */
function combinePluginSources(originals: readonly PrivateSourceProof[]): PrivateSourceProof {
  const proofs = [...originals], controller = new AbortController();
  const dispose = () => { if (controller.signal.aborted) return; controller.abort(); for (const proof of proofs) { proof.signal.removeEventListener('abort', dispose); proof.dispose(); } proofs.length = 0; };
  const check = () => { try { controller.signal.throwIfAborted(); for (const proof of proofs) proof.assertCurrent(); } catch { dispose(); throw denied(); } };
  for (const proof of proofs) proof.signal.addEventListener('abort', dispose, { once: true });
  return Object.freeze({ signal: controller.signal, assertCurrent: check, assertFresh: async () => { check(); for (const proof of proofs) { await proof.assertFresh(); check(); } }, dispose });
}
