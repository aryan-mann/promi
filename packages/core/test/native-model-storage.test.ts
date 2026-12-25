import { randomBytes } from "node:crypto";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import {
  builtinProviders, createModels, createProvider, nativeConfiguredChatApi,
  openaiProvider, parseNativeStoredModel, type ModelsStoreEntry,
} from "@promi/runtime/models";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxProvider } from "@promi/runtime/testing";
import { acquireProfileLock } from "../src/core/lifecycle/profile-lock.js";
import { claimNativeProfile } from "../src/core/prompts/profile.js";
import { openNativeModelStorage, createPrivateCredentialResolver } from "../src/core/models/storage.js";
import { loadNativeConfiguredProviders } from "../src/core/models/config.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";

// UNRUN. Actual native Models/host, real persistent files/ProfileLock/config/Vault.
// Only external provider HTTP and configured credential commands are synthetic boundaries.
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function fixture(auth?: string) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-native-storage-"));
  await chmod(root, 0o700); cleanups.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  const lock = claimNativeProfile(paths); cleanups.push(() => lock.release());
  await mkdir(paths.agentDir, { mode: 0o700 });
  if (auth !== undefined) await writeFile(paths.authFile, auth, { mode: 0o600 });
  const events: string[] = []; let notify: ((id: string) => void) | undefined;
  const resolver = createPrivateCredentialResolver({ env: { FIXTURE_KEY: "resolved-environment-key" } });
  let resolves = 0;
  const options = { paths, lock, nativeModelsCacheFile: join(paths.agentDir, "model-catalogue.v1.json"),
    resolver: { resolve: (config: string, env: Readonly<Record<string, string>>, signal?: AbortSignal) => { resolves++; return resolver.resolve(config, env, signal); } },
    onExternalChange: (id: string) => { events.push(id); notify?.(id); },
  };
  let storage = openNativeModelStorage(options); cleanups.push(() => storage.close());
  return { root, paths, lock, options, events, resolver,
    get storage() { return storage; }, get resolves() { return resolves; },
    notify: (callback: (id: string) => void) => { notify = callback; },
    reopen: () => { storage.close(); storage = openNativeModelStorage(options); return storage; },
  };
}
function nativeModel(provider = "catalogue") {
  const model = openaiProvider().getModels()[0]; if (!model) throw new Error("Missing native model fixture");
  return { ...model, provider };
}

describe("persistent native model storage (UNRUN)", () => {
  it("preserves original auth bytes on reads/rejected writes, lists without resolving, and never persists !command output", async () => {
    const original = '\uFEFF{\n  "openai": {"type":"api_key","key":"!printf command-key"},\n  "future": {"type":"future-v9","opaque":{"retain":true}}\n}\n';
    const f = await fixture(original);
    expect(await f.storage.credentials.list()).toEqual([{ providerId: "openai", type: "api_key" }]);
    expect(f.resolves).toBe(0);
    expect((await f.storage.credentials.read("openai"))?.type).toBe("api_key");
    expect(f.resolves).toBe(1);
    await f.storage.credentials.modify("openai", async current => { expect(current).toMatchObject({ key: "!printf command-key" }); return undefined; });
    await expect(f.storage.credentials.modify("openai", async () => { throw new Error("secret-error-canary"); })).rejects.not.toThrow("secret-error-canary");
    await expect(f.storage.credentials.read("future")).rejects.toThrow("Private model storage");
    await expect(f.storage.credentials.delete("future")).rejects.toThrow();
    expect(await readFile(f.paths.authFile, "utf8")).toBe(original);
    await f.storage.credentials.modify("anthropic", async () => ({ type: "api_key", key: "${FIXTURE_KEY}" }));
    expect(await f.storage.credentials.read("anthropic")).toMatchObject({ key: "resolved-environment-key" });
    const persisted = JSON.parse((await readFile(f.paths.authFile, "utf8")));
    expect(persisted.openai.key).toBe("!printf command-key");
    expect(persisted.future.opaque).toEqual({ retain: true });
    expect(persisted.anthropic.key).toBe("${FIXTURE_KEY}");
    expect((await lstat(f.paths.authFile)).mode & 0o777).toBe(0o600);
    expect(f.events).toEqual([]);
  });

  it("serializes all providers, cancels queued admission promptly, and persists a rotated token after its callback starts", async () => {
    const f = await fixture(JSON.stringify({ a: { type: "oauth", access: "a0", refresh: "r0", expires: 0 }, b: { type: "api_key", key: "b0" } }));
    const entered = gate(), release = gate(), controller = new AbortController();
    const first = f.storage.credentials.modify("a", async current => {
      entered.resolve(); await release.promise;
      if (current?.type !== "oauth") throw new Error("Missing fixture token");
      return { ...current, access: "a1", refresh: "r1", expires: Date.now() + 60_000 };
    }, { signal: controller.signal });
    await entered.promise;
    let secondEntered = false;
    const second = f.storage.credentials.modify("b", async current => { secondEntered = true; return { ...current, type: "api_key", key: "b1" }; });
    const waiting = new AbortController(); let invoked = false;
    const cancelled = f.storage.credentials.modify("c", async () => { invoked = true; return { type: "api_key", key: "must-not-write" }; }, { signal: waiting.signal });
    waiting.abort(new Error("cancel-secret-canary"));
    await expect(cancelled).rejects.not.toThrow("cancel-secret-canary");
    controller.abort(); expect(secondEntered).toBe(false); release.resolve();
    await Promise.all([first, second]);
    expect(invoked).toBe(false);
    expect(await f.storage.credentials.read("a")).toMatchObject({ access: "a1", refresh: "r1" });
    expect(await f.storage.credentials.read("b")).toMatchObject({ key: "b1" });
    expect(await f.storage.credentials.read("c")).toBeUndefined();
    expect(f.events).toEqual([]);
  });

  it("keeps actual native OAuth refresh rotation durable without incorrectly calling the external account-change hook", async () => {
    const f = await fixture(JSON.stringify({ synthetic: { type: "oauth", access: "old", refresh: "old-refresh", expires: 0 } }));
    const faux = fauxProvider({ provider: "synthetic" }), entered = gate(), release = gate();
    const native = createModels({ credentials: f.storage.credentials });
    native.setProvider({ ...faux.provider, auth: { oauth: {
      name: "Synthetic provider OAuth HTTP boundary", login: async () => { throw new Error("Not used"); },
      refresh: async credential => { entered.resolve(); await release.promise; return { ...credential, access: "new", refresh: "rotated", expires: Date.now() + 60_000 }; },
      toAuth: async credential => ({ apiKey: credential.access }),
    } } });
    const request = new AbortController();
    const auth = native.getAuth("synthetic", { signal: request.signal });
    await entered.promise; request.abort(); release.resolve();
    await auth.catch(() => undefined);
    await vi.waitFor(async () => expect(JSON.parse(await readFile(f.paths.authFile, "utf8")).synthetic.refresh).toBe("rotated"));
    expect(f.events).toEqual([]);
    f.reopen(); expect(await f.storage.credentials.read("synthetic")).toMatchObject({ access: "new", refresh: "rotated" });
  });

  it("detects an unread external source change before exporting new credentials and revokes a real retained native operation", async () => {
    const f = await fixture(JSON.stringify({ scripted: { type: "api_key", key: "old" } }));
    const config = new ProductConfigStore(f.paths, { env: {}, resolveGithubToken: () => undefined }); cleanups.push(() => config.close());
    const auth = new NativeModelAuth(config, undefined, { checkLegacySources: () => f.storage.checkExternalChanges() }), host = new NativeModels(auth, { credentials: f.storage.credentials, modelsStore: f.storage.modelsStore }); cleanups.push(() => host.close());
    f.notify(id => host.credentialChanged(id));
    const faux = fauxProvider({ provider: "scripted" }); host.setProvider(faux.provider);
    const operation = await host.beginModelOperation({ model: { provider: "scripted", modelId: faux.getModel().id } });
    cleanups.push(() => operation.dispose());
    await writeFile(f.paths.authFile, JSON.stringify({ scripted: { type: "api_key", key: "new" } }), { mode: 0o600 });
    // Fence publication even with no later auth lookup, retry, or watcher.
    expect(() => operation.assertCurrent()).toThrow();
    expect(await f.storage.credentials.read("scripted")).toMatchObject({ key: "new" });
    expect(f.events).toEqual(["scripted"]);
    expect(() => operation.assertCurrent()).toThrow();
    // A fresh source check cannot resurrect the old owner.
    f.storage.checkExternalChanges(); await expect(operation.assertFresh()).rejects.toThrow();
    const current = await host.beginModelOperation({ model: { provider: "scripted", modelId: faux.getModel().id } }); current.dispose();
    await writeFile(f.paths.authFile, "{broken-private-input");
    expect(() => f.storage.checkExternalChanges()).toThrow();
    await expect(f.storage.credentials.modify("scripted", async () => ({ type: "api_key", key: "repair" }))).rejects.toThrow();
    expect(await readFile(f.paths.authFile, "utf8")).toBe("{broken-private-input");
  });

  it("does not consult command credentials or notify account changes on the selected Vault metadata path", async () => {
    const f = await fixture(JSON.stringify({ openai: { type: "api_key", key: "!printf legacy-command" } }));
    const config = new ProductConfigStore(f.paths, { env: {}, resolveGithubToken: () => undefined }); cleanups.push(() => config.close());
    let passiveChecks = 0;
    const slots = new PrivateCredentialSlots(config), auth = new NativeModelAuth(config, slots, {
      checkLegacySources: () => { passiveChecks++; f.storage.checkExternalChanges(); },
    });
    const host = new NativeModels(auth, { credentials: f.storage.credentials, modelsStore: f.storage.modelsStore }); cleanups.push(() => host.close());
    const vault = new CredentialVault({ path: f.paths.vaultFile, onChange: () => { void slots.refresh(); } }); cleanups.push(() => vault.close());
    await vault.setup(randomBytes(32).toString("hex")); slots.attach(vault);
    const entry = await vault.create({ key: "openai.key", value: randomBytes(32).toString("hex"), expectedRevision: (await vault.status()).revision });
    const state = await slots.metadata(auth.slot("openai")); if (state.configRevision === null) throw new Error("Private config unavailable");
    await slots.select(auth.slot("openai"), { action: "select", context: state.context, expectedConfigRevision: state.configRevision,
      targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
      selection: { reference: "{{openai.key}}", entryId: entry.id, revision: (await vault.status()).revision },
    }); await slots.refresh();
    const before = f.resolves, expiry = (await vault.status()).expiresAt;
    await host.models.checkAuth("openai"); await host.models.getAvailable("openai"); await host.models.refresh({ providers: ["openai"] });
    expect(f.resolves).toBe(before); expect(passiveChecks).toBe(0);
    expect((await vault.status()).expiresAt).toBe(expiry);
    await vault.lock(); await slots.refresh(); expect(await host.models.checkAuth("openai")).toBeUndefined();
    expect(f.resolves).toBe(before);
  });

  it("persists native metadata/conditional compat, ETag and cadence across reopen, separately from models.json", async () => {
    const f = await fixture();
    await writeFile(f.paths.modelsFile, '{"providers":{}}\n', { mode: 0o600 });
    const model = { ...nativeModel(), headers: { "X-Private-Cache": "configured-header-fixture" }, inputLimits: { images: { resize: { maxWidth: 1000, maxBytes: 1024 } } }, samplingParams: { top_p: 0.5 } };
    const entry: ModelsStoreEntry = { models: [model], checkedAt: 12345, lastModified: 12300, etag: '"native-v1"' };
    await f.storage.modelsStore.write("catalogue", entry);
    expect((await lstat(f.options.nativeModelsCacheFile)).mode & 0o777).toBe(0o600);
    f.reopen(); expect(await f.storage.modelsStore.read("catalogue")).toEqual(entry);
    expect(await readFile(f.paths.modelsFile, "utf8")).toBe('{"providers":{}}\n');
    // A real native collection restores the actual persistent store without fetching.
    const native = createModels({ credentials: f.storage.credentials, modelsStore: f.storage.modelsStore });
    let current = [model], calls = 0;
    const provider = createProvider({ id: "catalogue", auth: { apiKey: { name: "Synthetic keyless catalogue", resolve: async () => ({ auth: {} }) } }, models: [], api: nativeConfiguredChatApi("openai-responses"),
      fetchModels: async () => { calls++; return current; },
    });
    native.setProvider(provider); await native.refresh({ allowNetwork: false });
    expect(native.getModels("catalogue")).toEqual([model]); expect(calls).toBe(0);
    current = [{ ...model, id: "new-model" }]; await native.refresh({ providers: ["catalogue"], force: true });
    expect(calls).toBe(1); expect((await f.storage.modelsStore.read("catalogue"))?.models[0]?.id).toBe("new-model");
    await Promise.all([f.storage.modelsStore.write("other", { models: [nativeModel("other")] }), f.storage.modelsStore.write("third", { models: [nativeModel("third")] })]);
    expect(await f.storage.modelsStore.read("other")).toBeDefined(); expect(await f.storage.modelsStore.read("third")).toBeDefined();
  });

  it("retains incompatible/forward cache bytes for recovery and rejects non-JSON or wrong conditional metadata without truncation", async () => {
    const f = await fixture();
    await f.storage.modelsStore.write("catalogue", { models: [nativeModel()] });
    const before = await readFile(f.options.nativeModelsCacheFile, "utf8");
    const future = { ...nativeModel(), compat: { supportsStrictMode: "wrong-type" } };
    expect(() => parseNativeStoredModel(future)).toThrow();
    // The persistence boundary validates real incoming metadata, not an accepted surrogate.
    const invalid = { ...nativeModel(), extension: () => "not-json" };
    await expect(f.storage.modelsStore.write("catalogue", { models: [invalid] })).rejects.toThrow();
    expect(await readFile(f.options.nativeModelsCacheFile, "utf8")).toBe(before);
    await writeFile(f.options.nativeModelsCacheFile, '{"version":99,"providers":{}}\n');
    await expect(f.storage.modelsStore.delete("catalogue")).rejects.toThrow();
    expect(() => f.reopen()).toThrow();
    expect(await readFile(f.options.nativeModelsCacheFile, "utf8")).toBe('{"version":99,"providers":{}}\n');
  });

  it("requires exclusive live ProfileLock and canonical private non-shared files, rejecting symlink/hardlink or unsafe modes", async () => {
    const f = await fixture('{"openai":{"type":"api_key","key":"fixture"}}');
    expect(() => acquireProfileLock(f.paths.coreLockDir)).toThrow();
    expect(() => openNativeModelStorage(f.options)).toThrow();
    f.storage.close();
    const original = await readFile(f.paths.authFile); const alias = join(f.paths.agentDir, "alias.json");
    await link(f.paths.authFile, alias); expect(() => f.reopen()).toThrow();
    expect(await readFile(f.paths.authFile)).toEqual(original); await rm(alias);
    await rm(f.paths.authFile); await writeFile(alias, original, { mode: 0o600 }); await symlink(alias, f.paths.authFile);
    expect(() => f.reopen()).toThrow(); await rm(f.paths.authFile); await rm(alias);
    await writeFile(f.paths.authFile, original, { mode: 0o600 });
    // Create the unsafe fixture explicitly: umask 077 would silently turn 0644 into 0600.
    await chmod(f.paths.authFile, 0o644); expect(() => f.reopen()).toThrow();
    await chmod(f.paths.authFile, 0o600); f.reopen();
    f.lock.release(); await expect(f.storage.credentials.list()).rejects.toThrow();
  });

  it("fences changed configured command output without caching or rewriting its plaintext", async () => {
    const f = await fixture();
    const privateFile = join(f.paths.agentDir, "synthetic-command-source.txt");
    await writeFile(privateFile, "first-value", { mode: 0o600 });
    const command = `!cat '${privateFile}'`;
    await f.storage.credentials.modify("openai", async () => ({ type: "api_key", key: command }));
    expect(await f.storage.credentials.read("openai")).toMatchObject({ key: "first-value" });
    expect(f.events).toEqual([]);
    await writeFile(privateFile, "second-value");
    expect(await f.storage.credentials.read("openai")).toMatchObject({ key: "second-value" });
    expect(f.events).toEqual(["openai"]);
    expect(JSON.parse(await readFile(f.paths.authFile, "utf8")).openai.key).toBe(command);
  });

  it("refuses malformed and forward auth containers at open without rewriting a repair", async () => {
    const f = await fixture(); f.storage.close();
    for (const bytes of ["{bad", '{"version":2,"providers":{}}', '{"openai":{"type":"oauth","access":7}}']) {
      await writeFile(f.paths.authFile, bytes, { mode: 0o600 });
      expect(() => f.reopen()).toThrow("Private model storage");
      expect(await readFile(f.paths.authFile, "utf8")).toBe(bytes);
    }
  });

  it("bounds real synthetic auth commands and never exposes their command/output/error text", async () => {
    const resolver = createPrivateCredentialResolver({ env: {}, timeoutMs: 50, maxBytes: 8 });
    expect(await resolver.resolve("!printf tiny", {})).toBe("tiny");
    await expect(resolver.resolve("!printf secret-output-too-large", {})).rejects.not.toThrow("secret-output");
    await expect(resolver.resolve("!sleep 5; printf never", {})).rejects.not.toThrow("sleep");
    const cancel = new AbortController(), request = resolver.resolve("!sleep 5; printf secret", {}, cancel.signal); cancel.abort(new Error("private-cancel"));
    await expect(request).rejects.not.toThrow("private-cancel");
    await expect(resolver.resolve("$MISSING_PRIVATE_NAME", {})).rejects.not.toThrow("MISSING_PRIVATE_NAME");
  });

  it("loads bounded custom endpoint/overrides using native API factories and routes registration ABA through native authority invalidation", async () => {
    const f = await fixture(); const secret = randomBytes(24).toString("hex");
    const resolver = createPrivateCredentialResolver({ env: { CONFIG_KEY: secret } });
    const configuration = { providers: { custom: { api: "openai-completions", baseUrl: "https://provider.invalid/v1", apiKey: "$CONFIG_KEY", headers: { "X-Fixture": "literal" },
      models: [{ id: "configured", reasoning: true, contextWindow: 10000 }], modelOverrides: { configured: { name: "Changed", cost: { input: 0.25 } } },
    } } };
    await writeFile(f.paths.modelsFile, "// fixture config data\n" + JSON.stringify(configuration), { mode: 0o600 });
    const load = () => loadNativeConfiguredProviders({ storage: f.storage, bases: builtinProviders(), resolver });
    const providers = load(); const custom = providers[0]; if (!custom) throw new Error("Missing configured provider");
    const config = new ProductConfigStore(f.paths, { env: {}, resolveGithubToken: () => undefined }); cleanups.push(() => config.close());
    const auth = new NativeModelAuth(config), host = new NativeModels(auth, { credentials: f.storage.credentials, modelsStore: f.storage.modelsStore }); cleanups.push(() => host.close());
    host.setProvider(custom);
    const model = host.models.getModel("custom", "configured"); if (!model) throw new Error("Missing configured model");
    expect(model.name).toBe("Changed"); expect(model.cost.input).toBe(0.25);
    const network: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe("https://provider.invalid/v1/chat/completions");
      expect(request.headers.get("authorization")).toBe(`Bearer ${secret}`); expect(request.headers.get("x-fixture")).toBe("literal");
      return new Response('data: {"id":"fixture","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\ndata: {"id":"fixture","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
    };
    const result = await host.models.completeSimple(model, { messages: [{ role: "user", content: "synthetic", timestamp: 0 }] }, { fetch: network });
    expect(result.stopReason).toBe("stop"); expect(JSON.stringify(result)).not.toContain(secret);
    const owner = await host.beginModelOperation({ model: { provider: "custom", modelId: "configured" } }); cleanups.push(() => owner.dispose());
    host.setProvider(load()[0]!); host.setProvider(custom);
    expect(() => owner.assertCurrent()).toThrow(); expect(() => auth.catalog("custom")).toThrow();
    // Unsupported shaping must block adoption, not be silently ignored.
    await writeFile(f.paths.modelsFile, JSON.stringify({ providers: { custom: { ...configuration.providers.custom, authHeader: true } } }));
    expect(load).toThrow("unsupported native adapter");
    expect(await readFile(f.paths.modelsFile, "utf8")).toContain("authHeader");
  });
});

// Append to packages/core/test/native-model-storage.test.ts. ALL UNRUN.
// Uses that accessible module's actual factory/storage fixture. Parent must compose
// with human Vault admission tests; no admission hook is removed or substituted.
it("Owner construction rejects a released real object with a no-op method after same-PID reacquisition", async () => {
  const f = await fixture('{"a":{"type":"api_key","key":"synthetic-only"}}');
  const owner = JSON.parse(await readFile(join(f.lock.path, "owner.json"), "utf8"));
  f.storage.close(); f.lock.release(); f.lock.assertCurrent = () => {};
  const current = acquireProfileLock(f.paths.coreLockDir, { token: owner.token, now: () => new Date(owner.acquiredAt) });
  cleanups.push(() => current.release());
  const bytes = await readFile(join(current.path, "owner.json"));
  expect(() => openNativeModelStorage(f.options)).toThrow("Private model storage");
  current.assertCurrent(); expect(await readFile(join(current.path, "owner.json"))).toEqual(bytes);
});

it("Owner construction rejects structural lock DATA even while the actual owner is held", async () => {
  const f = await fixture(); f.storage.close(); let called = false;
  const lookalike = { path: f.lock.path, assertCurrent() { called = true; }, release() {} };
  expect(() => openNativeModelStorage({ ...f.options, lock: lookalike })).toThrow("Private model storage");
  expect(called).toBe(false); f.lock.assertCurrent();
});

it("Owner publication and failure recovery cannot reuse a released object overwritten during async modification", async () => {
  const original = '{"a":{"type":"api_key","key":"old-synthetic"}}';
  const f = await fixture(original), entered = gate(), resume = gate();
  const operation = f.storage.credentials.modify("a", async current => {
    entered.resolve(); await resume.promise;
    return { ...current, type: "api_key", key: "must-not-publish" };
  });
  // Attach the rejection handler before resuming the asynchronous callback.
  const rejected = expect(operation).rejects.toThrow("Private model storage");
  await entered.promise;
  const owner = JSON.parse(await readFile(join(f.lock.path, "owner.json"), "utf8"));
  f.lock.release(); f.lock.assertCurrent = () => {};
  const current = acquireProfileLock(f.paths.coreLockDir, { token: owner.token, now: () => new Date(owner.acquiredAt) });
  cleanups.push(() => current.release());
  resume.resolve(); await rejected;
  await expect(f.storage.credentials.list()).rejects.toThrow("Private model storage");
  expect(() => f.storage.checkExternalChanges()).toThrow("Private model storage");
  expect(await readFile(f.paths.authFile, "utf8")).toBe(original); current.assertCurrent();
});
