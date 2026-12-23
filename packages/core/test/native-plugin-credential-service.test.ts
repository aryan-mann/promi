// Real manifest/NativePluginManager binding, real Vault, real private credential owner and
// PluginProxyHttp. Only the network and the task owner's acquire wrapper are synthetic: this
// checks what `host.credentialFetch` sends and returns, not task ownership (covered by
// native-private-authority.test.ts).
import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { MemoryStorage } from "@promi/runtime/native";
import { CredentialUnavailableError } from "@promi/runtime/plugins";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { NativePluginPrivateCredentials } from "../src/core/vault/plugin-private.js";
import { PluginProxyHttp } from "../src/core/vault/plugin-proxy-http.js";
import { createPluginCredentialFetch, createPluginCredentialServices } from "../src/core/vault/plugin-credential-service.js";
import type { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import type { NativeContext, NativeCredentialFetchInit, NativePluginInvocation } from "../src/core/system/plugins/contract.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function setup(credentialAuth?: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "native-plugin-credential-service-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  // A copy of the fixture, optionally declaring where its key goes.
  const pluginRoot = join(root, "credential-plugin");
  cpSync(fileURLToPath(new URL("./fixtures/credential-plugin/", import.meta.url)), pluginRoot, { recursive: true });
  if (credentialAuth) {
    const manifest = JSON.parse(readFileSync(join(pluginRoot, "plugin.json"), "utf8"));
    manifest.extensions["com.promi"].configuration.schema.properties.apiKey.credentialAuth = credentialAuth;
    writeFileSync(join(pluginRoot, "plugin.json"), JSON.stringify(manifest));
  }
  const discovery = join(root, "empty-discovery"); mkdirSync(discovery);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "credential-service-test" }),
  }); cleanup.push(() => runtime.close());
  const manager = new NativePluginManager(paths, config, {
    ...runtime.pluginBindings(),
    builtIns: [{ root: pluginRoot, source: "Optional" as const }],
    withIdleRebind: async publish => { await publish(); },
    consent: () => true,
  });
  manager.bindHarness(runtime.engine); runtime.install(manager.authorityExtension());
  cleanup.push(() => manager.close());
  await manager.reloadPlugins();
  const id = "credential-fixture";
  await manager.setPreference(id, "enabled"); await manager.whenApplied();

  mkdirSync(dirname(paths.vaultFile), { recursive: true }); chmodSync(dirname(paths.vaultFile), 0o700);
  const vault = new CredentialVault({ path: paths.vaultFile }); cleanup.push(() => vault.close());
  await vault.setup(randomBytes(32).toString("hex"));
  const secret = `SYNTHETIC_READER_${randomBytes(16).toString("hex")}`;
  const sent: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
  let reply: (url: string) => Response | Promise<Response> = () => Response.json({ data: { content: "PAGE" } });
  const network: typeof fetch = async (input, init) => {
    sent.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers), body: init?.body ? await new Response(init.body).text() : "" });
    return reply(String(input));
  };
  const owner = () => {
    const credentials = new NativePluginPrivateCredentials({ plugins: manager, vault, proxy: new PluginProxyHttp(network) });
    credentials.bindTaskSignal(() => new AbortController().signal);
    cleanup.push(() => credentials.close());
    return credentials;
  };
  const credentials = owner();
  const slots: string[] = [];
  const authority = { acquire: (_task: unknown, key: string, factory: (scope: { signal: AbortSignal; beforeUse(): Promise<void> }) => unknown) => {
    slots.push(key); return factory({ signal: new AbortController().signal, beforeUse: async () => {} });
  } } as unknown as NativePrivateAuthority;
  const ctx = {} as NativeContext;
  const inv = (): NativePluginInvocation => {
    const source = manager.source(id); if (!source) throw new Error("source missing");
    return { source, taskId: "task" as never, conversationId: "chat" as never, callId: "call", assertCurrent() {} };
  };
  const services = createPluginCredentialServices({ credentials });
  const keyed = createPluginCredentialFetch({ plugins: () => manager, authority, credentials });
  const status = async () => (await services["promi.credentials.status"]!(inv(), {}, ctx) as { status: string }).status;
  const send = (url: string, init?: NativeCredentialFetchInit) => keyed(inv(), url, init, ctx);

  // The person chooses a key in Settings (saved reference + Vault approval for this consumer).
  const choose = async (hosts?: string[]) => {
    const entry = await vault.create({ key: "reader.key", value: secret, ...(hosts ? { hosts } : {}), expectedRevision: (await vault.status()).revision });
    await manager.update(id, { configuration: { apiKey: "{{reader.key}}" } }, { waitForApply: true });
    const binding = manager.credentialBinding(id, "apiKey");
    await vault.bindAll(binding.slot, [{ consumer: binding.consumer, label: binding.label }], "{{reader.key}}", (await vault.list()).revision, { expectedEntryId: entry.id });
    return entry;
  };
  const setHosts = async (entryId: string, hosts: string[]) => {
    await vault.updateMetadata(entryId, { description: "", hints: [], hosts, expectedRevision: (await vault.list()).revision });
  };
  const fetcher = (owner: NativePluginPrivateCredentials) => createPluginCredentialFetch({ plugins: () => manager, authority, credentials: owner });
  return { id, manager, vault, secret, sent, setReply: (next: typeof reply) => { reply = next; }, owner, authority, credentials, inv, ctx, status, send, choose, setHosts, slots, fetcher };
}

it("needs a chosen key that is allowed on every host the plugin declared", async () => {
  const t = await setup();
  expect(await t.status()).toBe("not-configured");
  await expect(t.send("https://r.jina.ai/")).rejects.toMatchObject({ name: "CredentialUnavailableError", status: "not-configured" });
  // With no chosen key there is nothing to use, and no key dialog opens.
  await expect(t.credentials.select(t.inv())).rejects.toThrow(/Private plugin authority unavailable/);

  // A key with no hosts, or hosts that don't cover r.jina.ai and api.jina.ai, can't be used.
  const entry = await t.choose();
  expect(t.manager.credentialBinding(t.id, "apiKey").hosts).toEqual(["r.jina.ai", "api.jina.ai"]);
  expect(await t.status()).toBe("missing-hosts");
  await expect(t.send("https://r.jina.ai/")).rejects.toBeInstanceOf(CredentialUnavailableError);
  await t.setHosts(entry.id, ["r.jina.ai"]);
  expect(await t.status()).toBe("missing-hosts");
  await t.setHosts(entry.id, ["*.jina.ai"]);
  expect(await t.status()).toBe("ready");
  expect(t.sent).toHaveLength(0);

  // Narrowing the key's hosts takes effect on the next request.
  await t.setHosts(entry.id, ["r.jina.ai"]);
  await expect(t.send("https://r.jina.ai/")).rejects.toMatchObject({ status: "missing-hosts" });
  expect(t.sent).toHaveLength(0);
});

it("proxies any method, body and key placement to allowed hosts, and refuses everything else", async () => {
  const t = await setup();
  await t.choose(["r.jina.ai", "api.jina.ai"]);

  const page = await t.send("https://r.jina.ai/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://example.com/" }) });
  expect(await page.json()).toEqual({ data: { content: "PAGE" } });
  expect(t.sent[0]).toMatchObject({ url: "https://r.jina.ai/", method: "POST", body: JSON.stringify({ url: "https://example.com/" }) });
  expect(t.sent[0]!.headers.get("authorization")).toBe(`Bearer ${t.secret}`);

  // Any path and query; the request can't choose where the key goes.
  await t.send("https://api.jina.ai/v1/embed?model=x", { headers: { "x-trace": "1" }, key: { query: "x" } } as never);
  expect(t.sent[1]!.url).toBe("https://api.jina.ai/v1/embed?model=x");
  expect(t.sent[1]!.headers.get("authorization")).toBe(`Bearer ${t.secret}`);
  expect(t.sent[1]!.headers.get("x-trace")).toBe("1");
  await t.send("https://api.jina.ai/v1/x?q=1");
  expect(new URL(t.sent[2]!.url).searchParams.get("q")).toBe("1");
  // Forms and other bodies pass through.
  const form = new FormData(); form.set("file", new Blob(["hello"]), "a.txt");
  await t.send("https://api.jina.ai/upload", { method: "PUT", body: form });
  expect(t.sent[3]!.headers.get("content-type")).toMatch(/^multipart\/form-data/u);
  expect(t.sent[3]!.body).toContain("hello");

  const before = t.sent.length;
  for (const [url, init] of [
    ["https://attacker.invalid/", undefined],
    ["https://other.jina.ai/", undefined], // the plugin declared only r and api
    ["https://r.jina.ai.attacker.invalid/", undefined],
    ["http://r.jina.ai/", undefined],
    ["https://r.jina.ai:8443/", undefined],
    ["https://user@r.jina.ai/", undefined],
    ["https://r.jina.ai/", { headers: { authorization: "Bearer mine" } }],
    ["https://r.jina.ai/", { headers: { cookie: "a=b" } }],
    ["https://r.jina.ai/", { headers: { range: "bytes=0-3" } }],
    ["https://r.jina.ai/", { headers: { "accept-encoding": "br" } }],
  ] as Array<[string, NativeCredentialFetchInit | undefined]>) await expect(t.send(url, init), url).rejects.toThrow();
  expect(t.sent.length).toBe(before);
});

it("follows redirects only to allowed hosts and stops responses that echo the key", async () => {
  const t = await setup();
  await t.choose(["r.jina.ai", "api.jina.ai"]);
  t.setReply(url => url.startsWith("https://r.jina.ai/") ? new Response(null, { status: 302, headers: { location: "https://api.jina.ai/next" } }) : new Response("NEXT"));
  expect(await (await t.send("https://r.jina.ai/")).text()).toBe("NEXT");
  expect(t.sent.map(request => request.url)).toEqual(["https://r.jina.ai/", "https://api.jina.ai/next"]);
  expect(t.sent[1]!.headers.get("authorization")).toBe(`Bearer ${t.secret}`);

  t.sent.length = 0;
  t.setReply(() => new Response(null, { status: 302, headers: { location: "https://attacker.invalid/steal" } }));
  const refused = await t.send("https://r.jina.ai/");
  expect(refused.status).toBe(302);
  expect(t.sent).toHaveLength(1);

  // The key split across chunks is still caught, before its last bytes reach the plugin.
  const half = Math.floor(t.secret.length / 2);
  t.setReply(() => new Response(new ReadableStream({ start(controller) {
    const encoder = new TextEncoder();
    controller.enqueue(encoder.encode(`ok ${t.secret.slice(0, half)}`)); controller.enqueue(encoder.encode(`${t.secret.slice(half)} tail`)); controller.close();
  } })));
  const echoed = await t.send("https://r.jina.ai/");
  const reader = echoed.body!.getReader(); let seen = "";
  await expect((async () => { for (;;) { const part = await reader.read(); if (part.done) return; seen += new TextDecoder().decode(part.value); } })()).rejects.toThrow(/contained the key/u);
  expect(seen).not.toContain(t.secret);
  // Encoded echoes and echoed headers are caught too; long clean streams pass through intact.
  t.setReply(() => new Response(`x=${encodeURIComponent(t.secret)}`, { headers: { "x-echo": t.secret, "x-fine": "1" } }));
  const encoded = await t.send("https://r.jina.ai/");
  expect(encoded.headers.get("x-echo")).toBeNull();
  expect(encoded.headers.get("x-fine")).toBe("1");
  await expect(encoded.text()).rejects.toThrow();
  const long = "a".repeat(200_000);
  t.setReply(() => new Response(long));
  expect(await (await t.send("https://r.jina.ai/")).text()).toBe(long);

  // Base64 at any offset inside a larger blob, and hex, are caught too.
  for (const body of [Buffer.from(`ab${t.secret}cd`).toString("base64"), Buffer.from(`x${t.secret}`).toString("base64url"), Buffer.from(t.secret).toString("hex")]) {
    t.setReply(() => new Response(body));
    await expect((await t.send("https://r.jina.ai/")).text(), body).rejects.toThrow();
  }
  // Network errors never pass through.
  t.setReply(() => { throw new TypeError(`fetch failed for https://api.jina.ai/ with ${t.secret}`); });
  const failure = await t.send("https://api.jina.ai/").catch((error: Error) => error);
  expect(String(failure)).not.toContain(t.secret);
});

it("stops sending once the plugin is off", async () => {
  const t = await setup();
  await t.choose(["*.jina.ai"]);
  const old = t.inv();
  await t.manager.setPreference(t.id, "disabled"); await t.manager.whenApplied();
  await expect(t.fetcher(t.credentials)(old, "https://r.jina.ai/", undefined, t.ctx)).rejects.toThrow();
  expect(t.sent).toHaveLength(0);
});

it("puts the key where the manifest says: any header and prefix, or a query parameter", async () => {
  const header = await setup({ header: "x-api-key" });
  await header.choose(["*.jina.ai"]);
  await header.send("https://api.jina.ai/v1/x");
  expect(header.sent[0]!.headers.get("x-api-key")).toBe(header.secret);
  expect(header.sent[0]!.headers.get("authorization")).toBeNull();
  await expect(header.send("https://api.jina.ai/v1/x", { headers: { "X-Api-Key": "mine" } })).rejects.toThrow();

  const query = await setup({ query: "key" });
  await query.choose(["*.jina.ai"]);
  await query.send("https://api.jina.ai/v1/x?q=1");
  const url = new URL(query.sent[0]!.url);
  expect(url.searchParams.get("key")).toBe(query.secret);
  expect(url.searchParams.get("q")).toBe("1");
  await expect(query.send("https://api.jina.ai/v1/x?key=mine")).rejects.toThrow();
  expect(query.sent).toHaveLength(1);
  // Changing where the key goes is a manifest field, so it needs the person to choose the key again.
  expect(query.manager.credentialBinding(query.id, "apiKey").auth).toEqual({ query: "key" });
});
