import { vaultKeyHostAllowed } from '@promi/protocol';
import { reflected } from './secret-reflection.js';
import type { VaultBoundUse } from './store.js';

/** Where Core puts the key. Never caller-chosen per request beyond these shapes. */
export type PluginProxyAuth =
  | { readonly header: string; readonly prefix: string }
  | { readonly query: string };

/** Thrown to plugin code. Messages name hosts and rules only, never values or upstream errors. */
export class PluginProxyError extends Error { override name = 'PluginProxyError'; }

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/u;
const QUERY = /^[A-Za-z0-9_.~-]{1,100}$/u;
const forbidden = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'upgrade', 'cookie',
  // Encodings fetch doesn't decode, and byte ranges, would let an echoed key slip past the check.
  'accept-encoding', 'range', 'if-range',
]);
const MAX_REDIRECTS = 5;
const MAX_LIFETIME_MS = 10 * 60_000;

export function assertProxyAuth(auth: PluginProxyAuth): void {
  if ('query' in auth) { if (!QUERY.test(auth.query)) throw new PluginProxyError('Invalid key query parameter name'); return; }
  if (!TOKEN.test(auth.header) || forbidden.has(auth.header.toLowerCase()) || auth.header.toLowerCase() === 'content-type'
    || typeof auth.prefix !== 'string' || auth.prefix.length > 64 || /[\r\n\u0000]/u.test(auth.prefix)) throw new PluginProxyError('Invalid key header');
}

/** Byte-level KMP over every ordinary encoding of the key; holds back just enough to match
 * across chunks. Not DLP: an approved server can still transform the key in other ways. */
class EchoScanner {
  private readonly tables: number[][];
  private readonly positions: number[];
  readonly holdback: number;
  constructor(private readonly needles: Uint8Array[]) {
    this.tables = needles.map(needle => {
      const table = [0]; let j = 0;
      for (let i = 1; i < needle.length; i++) {
        while (j && needle[i] !== needle[j]) j = table[j - 1]!;
        if (needle[i] === needle[j]) j++;
        table[i] = j;
      }
      return table;
    });
    this.positions = needles.map(() => 0);
    this.holdback = Math.max(0, ...needles.map(needle => needle.length - 1));
  }
  /** True when any needle completes inside `bytes` (continuing from earlier chunks). */
  push(bytes: Uint8Array): boolean {
    for (let n = 0; n < this.needles.length; n++) {
      const needle = this.needles[n]!, table = this.tables[n]!; let p = this.positions[n]!;
      for (const byte of bytes) {
        while (p && byte !== needle[p]) p = table[p - 1]!;
        if (byte === needle[p]) p++;
        if (p === needle.length) return true;
      }
      this.positions[n] = p;
    }
    return false;
  }
  wipe() { for (const needle of this.needles) needle.fill(0); }
}

/** Base64 of `value` as it appears inside a larger encoded blob at each of the 3 byte offsets:
 * only the characters that depend on `value` alone, so any surrounding bytes still match. */
function base64Cores(bytes: Buffer, url: boolean): string[] {
  const out: string[] = [];
  for (let pad = 0; pad < 3; pad++) {
    const encoded = Buffer.concat([Buffer.alloc(pad), bytes]).toString(url ? 'base64url' : 'base64').replace(/=+$/u, '');
    const start = Math.ceil(pad * 4 / 3), end = Math.floor((pad + bytes.length) * 4 / 3);
    if (end - start >= 8) out.push(encoded.slice(start, end));
  }
  return out;
}

function needles(value: string): Uint8Array[] {
  const encoder = new TextEncoder(), bytes = Buffer.from(value);
  const percent = encodeURIComponent(value);
  const forms = new Set([value, percent, percent.replace(/%[0-9A-F]{2}/gu, part => part.toLowerCase()),
    new URLSearchParams([['k', value]]).toString().slice(2), JSON.stringify(value).slice(1, -1),
    ...base64Cores(bytes, false), ...base64Cores(bytes, true), bytes.toString('hex'), bytes.toString('hex').toUpperCase()]);
  return [...forms].filter(form => form.length > 0).map(form => encoder.encode(form));
}

/** A streaming HTTPS proxy for plugin code: any path, method, body and response type, to hosts
 * the plugin declared AND the key allows. Core adds the key; the plugin never sees it. */
export class PluginProxyHttp {
  constructor(private readonly network: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  createFetch(policy: Readonly<{ needs: readonly string[]; auth: PluginProxyAuth; redirect?: 'error' }>, use: VaultBoundUse, lifetime: AbortSignal, assertCurrent: () => void): typeof fetch {
    assertProxyAuth(policy.auth);
    const redirect = policy.redirect ?? 'manual';
    const needs = Object.freeze([...policy.needs]), auth = Object.freeze({ ...policy.auth });
    const authHeader = 'header' in auth ? auth.header.toLowerCase() : undefined;
    const allowed = (url: URL) => url.protocol === 'https:' && !url.port && !url.username && !url.password
      && vaultKeyHostAllowed(needs, url.hostname) && vaultKeyHostAllowed(use.hosts, url.hostname);
    const refuse = (url: URL) => new PluginProxyError(
      !vaultKeyHostAllowed(needs, url.hostname) ? `${url.hostname} isn't one of the hosts this plugin declared for its key`
      : !vaultKeyHostAllowed(use.hosts, url.hostname) ? `The chosen key isn't allowed on ${url.hostname}; add it to the key's hosts in Settings`
      : 'Only https:// addresses on the default port, without user names, can use the key');

    return async (input, init) => {
      const callerSignal = init?.signal === undefined ? (input instanceof Request ? input.signal : undefined) : init.signal;
      const signal = AbortSignal.any([lifetime, use.signal, AbortSignal.timeout(MAX_LIFETIME_MS), ...(callerSignal ? [callerSignal] : [])]);
      const check = () => { signal.throwIfAborted(); assertCurrent(); use.assertCurrent(); };
      check();
      let request: Request;
      try { request = new Request(input, init); } catch { throw new PluginProxyError('Invalid request'); }
      let url = new URL(request.url), method = request.method;
      if (!allowed(url)) throw refuse(url);
      if ('query' in auth && url.searchParams.has(auth.query)) throw new PluginProxyError(`Don't set the ${auth.query} query parameter; Promi adds the key`);
      const headers = new Headers();
      for (const [name, value] of request.headers) {
        if (forbidden.has(name) || name === authHeader) throw new PluginProxyError(`The ${name} header can't be set on a keyed request`);
        headers.set(name, value);
      }
      let body: ReadableStream<Uint8Array> | null = request.body;

      let scanner: EchoScanner | undefined, upstream: Response | undefined;
      try {
        for (let hop = 0; ; hop++) {
          check();
          upstream = await use.withSecret(async secret => {
            check(); // withSecret refreshed the store asynchronously; recheck the source before dispatch.
            if (!secret || secret.length > 8192 || /[\r\n\u0000]/u.test(secret)) throw new PluginProxyError('The saved key is not usable');
            scanner ??= new EchoScanner(needles(secret));
            const target = new URL(url);
            const sent = new Headers(headers);
            if ('query' in auth) target.searchParams.set(auth.query, secret); else sent.set(auth.header, auth.prefix + secret);
            try {
              return await this.network(target, { method, headers: sent, signal, redirect, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
                ...(body ? { body, duplex: 'half' } : {}) } as RequestInit);
            } finally { if ('header' in auth) sent.delete(auth.header); }
          });
          check();
          if (redirect === 'error') break; // Never enter the proxy's own redirect loop either.
          const location = upstream.headers.get('location');
          if (![301, 302, 303, 307, 308].includes(upstream.status) || !location || hop >= MAX_REDIRECTS) break;
          let next: URL;
          try { next = new URL(location, url); } catch { break; }
          // Follow only to hosts the key may go to, and only when no body has to be resent.
          const toGet = upstream.status === 303 || ((upstream.status === 301 || upstream.status === 302) && method === 'POST');
          if (!allowed(next) || (body && !toGet)) break;
          if ('query' in auth) next.searchParams.delete(auth.query);
          await upstream.body?.cancel().catch(() => {});
          if (toGet) { method = method === 'HEAD' ? 'HEAD' : 'GET'; body = null; headers.delete('content-type'); }
          url = next;
        }
      } catch (error) {
        scanner?.wipe(); await upstream?.body?.cancel().catch(() => {});
        if (error instanceof PluginProxyError) throw error;
        signal.throwIfAborted();
        // Network errors can carry the full URL (and a query key); never pass them through.
        throw new PluginProxyError('The keyed request failed');
      }
      const response = upstream!, echo = scanner!;
      // Headers and status text are small: drop any that contain the key in an ordinary form.
      const { out, statusText } = await use.withSecret(value => {
        const out = new Headers();
        for (const [name, content] of response.headers) {
          if (name === 'content-length' || name === 'content-encoding' || name === 'set-cookie' || reflected(name, value) || reflected(content, value)) continue;
          out.append(name, content);
        }
        return { out, statusText: reflected(response.statusText, value) ? '' : response.statusText };
      });
      if (!response.body || [204, 205, 304].includes(response.status)) {
        echo.wipe(); await response.body?.cancel().catch(() => {});
        return new Response(null, { status: response.status, statusText, headers: out });
      }
      const reader = response.body.getReader();
      let held = new Uint8Array(0);
      const onAbort = () => { finish(); void reader.cancel().catch(() => {}); };
      const finish = () => { echo.wipe(); held.fill(0); signal.removeEventListener('abort', onAbort); };
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            check();
            const part = await reader.read();
            check();
            if (part.done) { if (held.length) controller.enqueue(held); held = new Uint8Array(0); finish(); controller.close(); return; }
            if (echo.push(part.value)) throw new PluginProxyError('The response contained the key, so Promi stopped it');
            const joined = new Uint8Array(held.length + part.value.length); joined.set(held); joined.set(part.value, held.length);
            const cut = Math.max(0, joined.length - echo.holdback);
            if (cut) controller.enqueue(joined.slice(0, cut));
            held.fill(0); held = joined.slice(cut); joined.fill(0);
          } catch (error) {
            finish(); void reader.cancel().catch(() => {});
            controller.error(error instanceof PluginProxyError ? error : new PluginProxyError('The keyed response was interrupted'));
          }
        },
        cancel() { finish(); return reader.cancel().catch(() => {}); },
      });
      signal.addEventListener('abort', onAbort, { once: true });
      return new Response(stream, { status: response.status, statusText, headers: out });
    };
  }
}
