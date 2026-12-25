import { createHash } from "node:crypto";
import { reflected } from "../../vault/secret-reflection.js";
import type { CredentialVault } from "../../vault/store.js";
import type { NativeSourceGuard } from "../../vault/private-authority.js";
import type { OAuthStorage } from "./adapter.js";

/** The manager is shared, but an OAuth provider must retain only its own attempt's
 * authority. Neither a renamed server nor a replacement definition inherits it. */
export class McpVaultStores {
  private readonly stores = new Map<string, { url: string; options: OAuthStorage }>();
  readonly manager: OAuthStorage = {
    hostOAuthForServer: (name, url) => {
      const store = this.stores.get(name);
      if (!store || url !== store.url) throw new Error("Connection changed");
      return store.options;
    },
  };

  async bind(vault: CredentialVault, name: string, url: string, source: unknown,
    guard: NativeSourceGuard, config: NativeSourceGuard, onLock: () => void) {
    const scope = createHash("sha256").update(JSON.stringify([name, url, source])).digest("hex");
    const record = await vault.openMcpOAuth(scope);
    try { guard.assertCurrent(); } catch (error) { record?.dispose(); throw error; }
    let bound = false, retained = false, removing = false;
    const available = () => {
      guard.assertCurrent();
      if (!record || record.signal.aborted) return false;
      if (!bound) {
        bound = true;
        record.signal.addEventListener("abort", onLock, { once: true, signal: guard.signal });
      }
      return true;
    };
    // Reads and mutations use the live Vault, never the adapter's global cache.
    // A host sign-out first retires the provider; its replacement authority can
    // delete just this record, not borrow any credentials from the retired source.
    const options = (owner: NativeSourceGuard, remove = false, signal = owner.signal): OAuthStorage => {
      const check = (server: string) => {
        if (server !== name || signal.aborted) throw new Error("Connection changed");
        owner.assertCurrent();
      };
      return { hostOAuth: {
        read(server) {
          check(server);
          if (remove) return undefined;
          const value = record?.read();
          if (value !== undefined && !available()) throw new Error("Vault locked");
          return value;
        },
        async write(server, value) {
          check(server);
          if (!record || (remove ? value !== undefined : !available())) throw new Error("Vault unavailable");
          const login = value === undefined ? undefined : JSON.parse(value);
          if (value !== undefined && login?.serverUrl !== url) throw new Error("Connection changed");
          const lostLogin = retained && !login?.tokens?.accessToken;
          await record.write(lostLogin ? undefined : value, { signal, assertCurrent: () => check(server) });
          check(server);
        },
      } };
    };
    const entry = { url, options: options(guard) };
    this.stores.set(name, entry);
    guard.signal.addEventListener("abort", () => {
      if (this.stores.get(name) === entry) this.stores.delete(name);
      if (!removing) record?.dispose();
    }, { once: true });
    return {
      url, available, storage: entry.options,
      async retainAuthorizedLogin() {
        if (!bound || !record) return;
        const raw = record.read();
        if (!raw || !JSON.parse(raw).tokens?.accessToken) return;
        await record.authorize({ signal: guard.signal, assertCurrent: guard.assertCurrent });
        guard.assertCurrent();
        retained = true;
      },
      async beforeUse(interactive: boolean) {
        if (bound) await record?.beforeUse(interactive);
        guard.assertCurrent();
      },
      assertSafe(value: unknown) {
        if (!bound) return;
        const raw = record?.read();
        if (!raw) return;
        const { tokens, clientInfo } = JSON.parse(raw);
        const text = JSON.stringify(value);
        for (const secret of [tokens?.accessToken, tokens?.refreshToken, clientInfo?.clientSecret]) {
          if (typeof secret === "string" && secret && reflected(text, secret)) throw new Error("Unsafe service response");
        }
      },
      signIn: (signal?: AbortSignal) => options(guard, false, signal),
      async signOut(clear: (storage: OAuthStorage) => Promise<void>) {
        guard.assertCurrent();
        removing = true;
        guard.dispose();
        try { await clear(options(config, true)); } finally { record?.dispose(); }
      },
    };
  }
}
