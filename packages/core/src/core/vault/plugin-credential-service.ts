import { CredentialUnavailableError, PLUGIN_HOST_SERVICES, type NativeCredentialStatus } from '@promi/runtime/plugins';
import type { NativeContext, NativeCredentialFetchInit, NativeJson, NativePluginInvocation, NativePluginService } from '../system/plugins/contract.js';
import type { NativePrivateAuthority } from './private-authority.js';
import type { NativePluginManager } from '../system/plugins/manager.js';
import { NativePluginPrivateCredentials, type PrivatePluginSelection } from './plugin-private.js';
import { assertProxyAuth, type PluginProxyAuth } from './plugin-proxy-http.js';
import { openPrivatePluginOperation } from './private-plugin-slots.js';

/** `promi.credentials.status` for every enabled plugin with an `apiKey` secret-ref field. */
export function createPluginCredentialServices(o: { credentials: NativePluginPrivateCredentials }): Record<string, NativePluginService> {
  if (!(o.credentials instanceof NativePluginPrivateCredentials)) throw new Error('Original private plugin owner missing');
  const status: NativePluginService = async (inv): Promise<NativeJson> => {
    inv.assertCurrent();
    const result = await o.credentials.keyStatus(inv.source);
    inv.assertCurrent(); return { status: result };
  };
  return { [PLUGIN_HOST_SERVICES.credentialStatus]: status };
}

/** `host.credentialFetch`: a keyed HTTPS proxy. The key never leaves Core; Core sends it only to
 * hosts the plugin declared and the key allows, and never opens a dialog. The person chooses the
 * key in the plugin's settings; with no usable key nothing is sent. */
export function createPluginCredentialFetch(o: { plugins(): NativePluginManager; authority: NativePrivateAuthority; credentials: NativePluginPrivateCredentials }) {
  if (!(o.credentials instanceof NativePluginPrivateCredentials)) throw new Error('Original private plugin owner missing');
  return async (inv: NativePluginInvocation, input: string | URL | Request, init: NativeCredentialFetchInit | undefined, ctx: NativeContext): Promise<Response> => {
    inv.assertCurrent();
    const rest: RequestInit = { ...(init ?? {}) };
    const state = await o.credentials.keyStatus(inv.source);
    inv.assertCurrent();
    if (state !== 'ready') throw new CredentialUnavailableError(state as Exclude<NativeCredentialStatus, 'ready'>);
    let selection: PrivatePluginSelection | undefined;
    try { selection = await o.credentials.select(inv); } catch { selection = undefined; }
    inv.assertCurrent();
    if (!selection) throw new CredentialUnavailableError('unavailable');
    // Where the key goes is fixed by the manifest (shown in Settings), never by the request:
    // a per-request choice could put the key where the approved service passes it onward.
    let declared: PluginProxyAuth;
    try { const auth = o.plugins().credentialBinding(inv.source.plugin, 'apiKey').auth; declared = 'query' in auth ? { query: auth.query } : { header: auth.header, prefix: auth.prefix ?? '' }; }
    catch { throw new CredentialUnavailableError('unavailable'); }
    assertProxyAuth(declared);
    const auth = declared;
    // One retained operation per plugin and key placement within a task.
    const slot = `promi.credentials:${inv.source.plugin}:${JSON.stringify(auth)}`;
    const op = await o.authority.acquire(inv.taskId, slot, scope => openPrivatePluginOperation(o.credentials, { invocation: inv, selection, proxy: auth }, scope));
    inv.assertCurrent(); op.assertCurrent();
    const signal = AbortSignal.any([op.signal, ...(rest.signal ? [rest.signal] : []), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
    return op.fetch(input, { ...rest, signal });
  };
}
