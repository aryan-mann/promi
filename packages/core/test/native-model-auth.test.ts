import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openaiProvider } from "@promi/runtime/models";
import { createAppPaths } from "@promi/config";
import { afterEach, describe, expect, it } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { NativeModelAuth } from "../src/core/models/auth.js";

// Intended destination: packages/core/test/native-model-auth.test.ts.
// Resolve pi-ai to native 1.5.0 during verification. No CodingAgent runtime,
// credential-shaped test doubles, global fetch/env mutation or live network.
// These are host component tests, NOT Durable or successful native inference evidence.
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-native-model-host-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanups.push(() => config.close());
  const secret = randomBytes(32).toString("hex");
  const requests: { url: string; auth: string | null }[] = [];
  // Only external I/O is synthetic; actual Vault encryption/store/grants are retained.
  const network: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
    return new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
  };
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(network));
  const auth = new NativeModelAuth(config, slots);
  cleanups.push(() => auth.close());
  const vault = new CredentialVault({ path: paths.vaultFile, onChange: () => { void slots.refresh(); } });
  cleanups.push(() => vault.close());
  await vault.setup(randomBytes(32).toString("hex"));
  slots.attach(vault);
  const entry = await vault.create({ key: "openai.api_key", value: secret, expectedRevision: 0 });
  const native = openaiProvider();
  const model = native.getModels()[0];
  if (!model) throw new Error("Native catalogue absent");
  const slot = auth.slot("openai");
  const approve = async () => {
    const state = await slots.metadata(slot);
    if (state.configRevision === null) throw new Error("Private configuration unavailable");
    await slots.select(slot, {
      action: "select", context: state.context, expectedConfigRevision: state.configRevision,
      targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
      selection: { reference: "{{openai.api_key}}", entryId: entry.id, revision: (await vault.status()).revision },
    });
  };
  return { root, paths, config, slots, auth, vault, secret, requests, model, native, slot, approve };
}

describe("native model host component (real Vault crypto/store; synthetic external HTTP)", () => {
  it("requires explicit UUID grant, bounds destination and revokes original scope on lock", async () => {
    const f = await fixture();
    // Text selection is not authorization and cannot trigger old-store fallback.
    f.config.setPrivateCredentialSelection(f.slot, "{{openai.api_key}}", 0);
    await expect(f.auth.capture(f.model)).rejects.toThrow("Host model operation unavailable or revoked");
    expect(f.requests).toHaveLength(0);
    await f.approve();
    const operation = await f.auth.capture(f.model);
    cleanups.push(() => operation.dispose());
    expect(operation.mode).toBe("host-transport");
    const response = await operation.fetch("https://api.openai.com/v1/responses", { method: "POST", body: "{}" });
    expect(await response.json()).toEqual({ ok: true });
    expect(f.requests).toEqual([{ url: "https://api.openai.com/v1/responses", auth: `Bearer ${f.secret}` }]);
    for (const url of ["https://api.openai.com/v1/responses?", "https://api.openai.com/v1/chat/completions", "https://other.invalid/v1/responses"]) {
      await expect(operation.fetch(url, { method: "POST" })).rejects.toThrow();
    }
    await expect(operation.fetch("https://api.openai.com/v1/responses", { method: "GET" })).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
    expect((await readFile(f.paths.vaultFile, "utf8"))).not.toContain(f.secret);
    expect(JSON.stringify(f.config.privateCredentialSelections())).not.toContain(f.secret);
    const locking = f.vault.lock();
    expect(operation.signal.aborted).toBe(true);
    await locking;
    await expect(operation.assertFresh()).rejects.toThrow();
    await expect(operation.fetch("https://api.openai.com/v1/responses", { method: "POST" })).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
  }, 120_000);

  it("rejects a modified native model and permanently retires replacement authority", async () => {
    const f = await fixture();
    await f.approve();
    await expect(f.auth.capture({ ...f.model, baseUrl: "https://other.invalid" })).rejects.toThrow();
    await expect(f.auth.capture({ ...f.model, name: `${f.model.name} overlay` })).rejects.toThrow();
    const operation = await f.auth.capture(f.model);
    cleanups.push(() => operation.dispose());
    f.auth.invalidate("openai");
    expect(operation.signal.aborted).toBe(true);
    await expect(operation.assertFresh()).rejects.toThrow();
    await expect(f.auth.capture(f.model)).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
  }, 120_000);

  it("pins legacy admission across selection and has a total bounded operation lifetime", async () => {
    const f = await fixture();
    const legacy = await f.auth.capture(f.model);
    cleanups.push(() => legacy.dispose());
    expect(legacy.mode).toBe("legacy");
    // It is never an anonymous transport, even before a private selection exists.
    await expect(legacy.fetch("https://api.openai.com/v1/responses", { method: "POST" })).rejects.toThrow();
    await f.approve();
    expect(legacy.signal.aborted).toBe(true);
    await expect(legacy.assertFresh()).rejects.toThrow();
    const operation = await f.auth.capture(f.model, { lifetimeMs: 20 });
    cleanups.push(() => operation.dispose());
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(operation.signal.aborted).toBe(true);
    await expect(operation.assertFresh()).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
  }, 120_000);

});
