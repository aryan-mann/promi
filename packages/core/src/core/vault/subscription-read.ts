import { vaultKeyHostAllowed } from '@promi/protocol';
import type { NativePluginSource } from '../system/plugins/contract.js';
import type { NativePluginManager } from '../system/plugins/manager.js';
import { VaultError } from './errors.js';
import { PluginProxyHttp } from './plugin-proxy-http.js';
import { reflected } from './secret-reflection.js';
import type { CredentialVault, VaultBoundUse } from './store.js';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
type Failure = 'locked' | 'not-configured' | 'approval-required' | 'missing-hosts' | 'unavailable'
  | 'invalid-path' | 'rate-limited' | 'forbidden' | 'invalid-response' | 'timeout' | 'cancelled';

/** Only fixed reasons cross the poll boundary. No URL, upstream message, body or cause. */
export class SubscriptionReadError extends Error {
  constructor(readonly code: Failure) {
    super(code);
    this.name = 'SubscriptionReadError';
  }
}

function failure(error: unknown): SubscriptionReadError {
  if (error instanceof SubscriptionReadError) return error;
  if (error instanceof VaultError) {
    if (error.code === 'LOCKED') return new SubscriptionReadError('locked');
    if (error.code === 'UNBOUND') return new SubscriptionReadError('approval-required');
  }
  return new SubscriptionReadError('unavailable');
}

function target(base: URL, path: string): URL {
  // Accept literal path segments only. Encoded separators, double decoding, backslashes,
  // dot segments and authority/scheme syntax must never affect resolution of the base.
  if (typeof path !== 'string' || path.length > 4096) throw new SubscriptionReadError('invalid-path');
  const [relative, query = '', extra] = path.split('?', 3);
  if (!relative || relative.split('/').some(s => !/^[\w.@~-]+$/u.test(s) || s === '.' || s === '..')
    || extra !== undefined || !/^(?:[\w.~&=+,:@/-]|%[0-9a-fA-F]{2})*$/u.test(query)) {
    throw new SubscriptionReadError('invalid-path');
  }
  const url = new URL(path, base);
  if (url.origin !== base.origin || url.pathname !== base.pathname + relative) throw new SubscriptionReadError('invalid-path');
  return url;
}

async function jsonText(response: Response, check: () => void): Promise<string> {
  if (response.status === 429) throw new SubscriptionReadError('rate-limited');
  if (response.status === 401 || response.status === 403) throw new SubscriptionReadError('forbidden');
  if (!response.ok || response.redirected) throw new SubscriptionReadError('unavailable');
  if (!response.body || !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')) {
    throw new SubscriptionReadError('invalid-response');
  }
  // Bound decoded bytes, independent of compression, Content-Length and chunk count.
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      check();
      if (part.done) break;
      if (length + part.value.length > MAX_BYTES) throw new SubscriptionReadError('invalid-response');
      bytes.set(part.value, length);
      length += part.value.length;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } finally {
    bytes.fill(0, 0, length);
    reader.releaseLock();
  }
}

/** Core owns one passive grant through event acceptance. Give the source only getJSON. */
export async function openSubscriptionRead(plugins: NativePluginManager, vault: CredentialVault,
  source: NativePluginSource, signal: AbortSignal): Promise<{
    getJSON: (path: string) => Promise<unknown>; assertCurrent: () => void; dispose: () => void;
  }> {
  if (signal.aborted) throw new SubscriptionReadError('cancelled');
  let captured: ReturnType<NativePluginManager['captureSource']> | undefined;
  let acquired: VaultBoundUse | undefined;
  const dispose = () => { acquired?.dispose(); captured?.dispose(); };
  try {
    const original = plugins.captureSource(source);
    captured = original;
    const lifetime = AbortSignal.any([signal, original.signal]);
    const binding = plugins.credentialBinding(source.plugin, 'apiKey');
    if (binding.source !== source.identity || binding.revision !== source.revision) throw new SubscriptionReadError('unavailable');
    if (!binding.reference) throw new SubscriptionReadError('not-configured');
    const base = new URL(binding.endpoint);
    if (base.protocol !== 'https:' || base.port || base.username || base.password || base.search || base.hash) {
      throw new SubscriptionReadError('unavailable');
    }
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    const use = await vault.acquireBoundUse(binding.consumer, binding.reference, { signal: lifetime, passive: true });
    acquired = use;
    const assertCurrent = () => {
      try {
        if (signal.aborted) throw new SubscriptionReadError('cancelled');
        original.assertCurrent();
        use.assertCurrent();
        const now = plugins.credentialBinding(source.plugin, 'apiKey');
        if (now.approvalContext !== binding.approvalContext || now.reference !== binding.reference || now.endpoint !== binding.endpoint) {
          throw new SubscriptionReadError('unavailable');
        }
      } catch (error) { dispose(); throw failure(error); }
    };
    assertCurrent();
    if (!binding.hosts.every(host => vaultKeyHostAllowed(use.hosts, host))) throw new SubscriptionReadError('missing-hosts');
    const auth = 'query' in binding.auth ? binding.auth : { header: binding.auth.header, prefix: binding.auth.prefix ?? '' };
    const get = new PluginProxyHttp().createFetch({ needs: binding.hosts, auth, redirect: 'error' }, use, lifetime, assertCurrent);
    const read = async (url: URL, request: AbortSignal, check: () => void): Promise<unknown> => {
      let response: Response | undefined;
      try {
        response = await get(url, { method: 'GET', signal: request, headers: { Accept: 'application/json' } });
        check();
        const text = await jsonText(response, check);
        check();
        // Also check decoded JSON strings and keys (e.g. Unicode escapes) before publication.
        const echo = await use.withSecret(secret => reflected(text, secret));
        check();
        if (echo) throw new SubscriptionReadError('invalid-response');
        try { return JSON.parse(text); } catch { throw new SubscriptionReadError('invalid-response'); }
      } finally { void response?.body?.cancel().catch(() => {}); }
    };
    const getJSON = async (path: string): Promise<unknown> => {
      assertCurrent();
      const url = target(base, path);
      const deadline = performance.now() + TIMEOUT_MS;
      const request = AbortSignal.any([use.signal, AbortSignal.timeout(TIMEOUT_MS)]);
      const check = () => {
        assertCurrent();
        if (request.aborted || performance.now() >= deadline) throw new SubscriptionReadError('timeout');
      };
      // Don't wait for a stalled transport or queued Vault refresh to acknowledge cancellation.
      let stop = () => {};
      const stopped = new Promise<never>((_, reject) => {
        stop = () => reject(new SubscriptionReadError('unavailable'));
        request.addEventListener('abort', stop, { once: true });
      });
      try {
        const result = await Promise.race([read(url, request, check), stopped]);
        check();
        return result;
      } catch (error) { check(); throw failure(error); }
      finally { request.removeEventListener('abort', stop); }
    };
    return Object.freeze({ getJSON, assertCurrent, dispose });
  } catch (error) {
    dispose();
    if (signal.aborted) throw new SubscriptionReadError('cancelled');
    throw failure(error);
  }
}
