import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { InMemoryCredentialStore, openaiProvider, type AuthOperationOptions, type ClassifierContext, type ModelsSimpleStreamOptions } from "@promi/runtime/models";
import { afterEach, describe, expect, it } from "vitest";
import { openPromiRuntime } from "@promi/runtime/node";
import { context as nativeContext, defineExtension, GenerationTask, hook } from "@promi/runtime/native";
import { ProductConfigStore } from "../src/core/config/store.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";

// Genuine native 1.5 Models/provider/SDK request paths. Real production age crypto,
// private file store and grants; ONLY external model HTTP is synthetic. No app,
// auth flow, live profile, process env mutation, global fetch stub or API sentinel.
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const text = "native synthetic response";
const routes = [
  { id: "openai", api: "openai-responses", endpoint: "https://api.openai.com/v1/responses" },
  { id: "anthropic", api: "anthropic-messages", endpoint: "https://api.anthropic.com/v1/messages?beta=true" },
  { id: "openrouter", api: "openai-completions", endpoint: "https://openrouter.ai/api/v1/chat/completions" },
  { id: "openrouter", api: "anthropic-messages", endpoint: "https://openrouter.ai/api/v1/messages?beta=true" },
  { id: "mistral", api: "mistral-conversations", endpoint: "https://api.mistral.ai/v1/chat/completions" },
] as const;
function sse(api: string, model: string): string {
  const events: [string, object][] = api === "anthropic-messages" ? [
    ["message_start", { type: "message_start", message: { id: "msg_native", type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }],
    ["message_stop", { type: "message_stop" }],
  ] : api === "openai-responses" ? [
    ["response.created", { type: "response.created", response: { id: "resp_native", output: [], status: "in_progress" } }],
    ["response.output_item.added", { type: "response.output_item.added", output_index: 0, item: { id: "item_native", type: "message", role: "assistant", content: [], status: "in_progress" } }],
    ["response.content_part.added", { type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }],
    ["response.output_text.delta", { type: "response.output_text.delta", item_id: "item_native", output_index: 0, content_index: 0, delta: text }],
    ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item: { id: "item_native", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] } }],
    ["response.completed", { type: "response.completed", response: { id: "resp_native", status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }],
  ] : [
    ["", { id: "chat_native", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] }],
    ["", { id: "chat_native", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }],
  ];
  return events.map(([event, data]) => `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`).join("")
    + (api === "openai-completions" || api === "mistral-conversations" ? "data: [DONE]\n\n" : "");
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
class ObservedStore extends InMemoryCredentialStore {
  readonly reads: string[] = [];
  override read(id: string, options?: AuthOperationOptions) { this.reads.push(id); return super.read(id, options); }
}
class ObservedVault extends CredentialVault {
  boundUseCalls = 0;
  override acquireBoundUse(...args: Parameters<CredentialVault["acquireBoundUse"]>) {
    this.boundUseCalls++;
    return super.acquireBoundUse(...args);
  }
}
async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-native-models-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanups.push(() => config.close());
  const secrets = new Map<string, string>();
  const requests: { url: string; auth: string | null; body: string; fixtureHeader: string | null }[] = [];
  let active: { id: string; api: string; endpoint: string; model: string } | undefined;
  let retryOnce = false;
  let beforeNetwork: (() => Promise<void>) | undefined;
  const network: typeof fetch = async (input, init) => {
    if (beforeNetwork) await beforeNetwork();
    const plan = active;
    if (!plan) throw new Error("Unexpected synthetic dispatch");
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const auth = headers.get(plan.id === "anthropic" ? "x-api-key" : "authorization");
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    requests.push({ url, auth, body, fixtureHeader: headers.get("x-fixture") });
    expect(url).toBe(plan.endpoint);
    expect(auth).toBe((plan.id === "anthropic" ? "" : "Bearer ") + secrets.get(plan.id));
    for (const secret of secrets.values()) expect(body).not.toContain(secret);
    if (retryOnce) { retryOnce = false; return new Response(null, { status: 500 }); }
    if (plan.id === "typesafe") return new Response(JSON.stringify({ answers: { allowed: { type: "noul", noul: 0.95 } } }), { headers: { "content-type": "application/json" } });
    if (plan.api === "openrouter-images") return new Response(JSON.stringify({ id: "image_native", choices: [{ message: { content: text, images: [] } }] }), { headers: { "content-type": "application/json" } });
    return new Response(sse(plan.api, plan.model), { headers: { "content-type": "text/event-stream" } });
  };
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(network));
  const auth = new NativeModelAuth(config, slots);
  const credentials = new ObservedStore();
  const ambient = new Map<string, string>();
  const host = new NativeModels(auth, { credentials, authContext: { env: async name => ambient.get(name), fileExists: async () => false } });
  cleanups.push(() => host.close());
  const password = randomBytes(32).toString("hex");
  const vault = new ObservedVault({ path: paths.vaultFile, onChange: () => { void slots.refresh(); } });
  cleanups.push(() => vault.close());
  await vault.setup(password); slots.attach(vault);
  const approve = async (id: string) => {
    let entry = (await vault.list()).entries.find(entry => entry.key === `${id}.api_key`);
    if (!entry) {
      const value = randomBytes(32).toString("hex"); secrets.set(id, value);
      entry = await vault.create({ key: `${id}.api_key`, value, expectedRevision: (await vault.status()).revision });
    }
    const state = await slots.metadata(auth.slot(id));
    if (state.configRevision === null) throw new Error("Private config unavailable");
    await slots.select(auth.slot(id), { action: "select", context: state.context, expectedConfigRevision: state.configRevision,
      targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
      selection: { reference: `{{${id}.api_key}}`, entryId: entry.id, revision: (await vault.status()).revision },
    });
  };
  const use = (plan: { id: string; api: string; endpoint: string }, model: string) => { active = { ...plan, model }; };
  const model = (id = "openai", api = "openai-responses") => {
    const listed = host.models.getModels(id).find(model => model.api === api);
    const selected = listed && host.models.getModel(id, listed.id);
    if (!selected) throw new Error(`Native static model absent: ${id}/${api}`);
    return selected;
  };
  return { root, paths, config, vault, slots, auth, credentials, ambient, host, password, secrets, requests, approve, use, model, network,
    retry: () => { retryOnce = true; }, blockNetwork: (wait: () => Promise<void>) => { beforeNetwork = wait; } };
}
const context = { messages: [{ role: "user" as const, content: "Reply using synthetic network only", timestamp: 0 }] };

describe("native host Models facade", () => {
  it("lists Astra on the two existing OpenAI routes without replacing older models", async () => {
    const { host } = await fixture();
    for (const [provider, api, baseUrl] of [
      ["openai", "openai-responses", "https://api.openai.com/v1"],
      ["openai-codex", "openai-codex-responses", "https://chatgpt.com/backend-api"],
    ] as const) {
      const models = host.models.getModels(provider);
      expect(models.filter(model => model.id === "gpt-6.3-astra")).toHaveLength(1);
      expect(models.some(model => model.id !== "gpt-6.3-astra")).toBe(true);
      expect(host.models.getModel(provider, "gpt-6.3-astra")).toMatchObject({
        provider, api, baseUrl, reasoning: true, input: ["text", "image"],
        thinkingLevelMap: { high: "high", xhigh: "xhigh", max: "max" },
      });
    }
  });
  it("reuses deeply frozen catalogues but gives single-model callers a detached working copy", async () => {
    const f = await fixture();
    const catalogue = f.host.models.getModels("openrouter");
    const model = catalogue[0];
    if (!model) throw new Error("OpenRouter catalogue absent");
    expect(f.host.models.getModels("openrouter")).toBe(catalogue);
    expect(Object.isFrozen(catalogue)).toBe(true);
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model.cost)).toBe(true);
    expect(Object.isFrozen(model.input)).toBe(true);
    const copy = f.host.models.getModel("openrouter", model.id);
    if (!copy) throw new Error("OpenRouter model absent");
    copy.name = "Caller-owned";
    expect(f.host.models.getModels("openrouter")[0]?.name).toBe(model.name);
    await f.approve("openrouter");
    const selected = f.host.models.getModels("openrouter");
    expect(selected).not.toBe(catalogue);
    expect(f.host.models.getModels("openrouter")).toBe(selected);
    f.host.deleteProvider("openrouter");
    expect(() => f.host.models.getModels("openrouter")).toThrow();
  });

  it.each([false, true])("binds actual native SQLite publication and beforeUse to real Vault authority (revoke=%s)", async revoke => {
    const f = await fixture();
    await f.approve("openai");
    const model = f.model(); f.use(routes[0], model.id);
    const ctx = nativeContext.BACKGROUND_CONTEXT;
    const databaseFile = join(f.root, "kernel", "session.sqlite");
    let markerCount = 0;
    const opened = await openPromiRuntime({ databaseFile, lockDirectory: join(f.root, "kernel-lock") }, {
      models: f.host.models,
      policy: () => ({ kind: "deny", revision: "synthetic-no-tools" }),
      settings: { compaction: { enabled: false }, retry: { enabled: false } },
      extensions: [defineExtension({ name: "fixture.native-vault", hooks: [hook(GenerationTask, {
        async beforeRequest() {
          if (revoke) { await f.vault.lock(); await f.slots.refresh(); }
        },
      })] })],
      beginModelOperation: input => f.host.beginModelOperation({ ...input, beforeUse: async () => {
        if (!input.beforeUse) throw new Error("Native authority barrier is missing");
        await input.beforeUse();
        const task = (await opened.runtime.engine.inspect(ctx)).tasks.find(task => task.record.id === input.taskId)?.record;
        expect(task?.modelOperation?.used).toBe(true);
        expect(f.vault.boundUseCalls).toBe(0);
        markerCount++;
      } }),
    });
    cleanups.push(() => opened.close());
    const conversation = await opened.runtime.create("native-vault-publication", {
      cwd: f.root, model: { provider: "openai", modelId: model.id },
    });
    const submission = await opened.runtime.submit("native-vault-publication", {
      requestId: "native-vault-publication", type: "input", content: "Use synthetic network only",
    });
    await submission.wait(ctx);
    await opened.runtime.engine.waitForIdle(ctx);
    const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, ctx)).items;
    const accepted = entries.flatMap(entry => entry.model ?? []).filter(message => message.role === "assistant" && message.stopReason === "stop");
    expect(markerCount).toBe(1);
    // One retained task admission; only a dispatched HTTP request adds the
    // transport's separate, same-epoch exact-destination secret-use lease.
    expect(f.vault.boundUseCalls).toBe(revoke ? 1 : 2);
    expect(f.requests).toHaveLength(revoke ? 0 : 1);
    expect(accepted).toHaveLength(revoke ? 0 : 1);
    if (!revoke) expect(accepted[0]?.content).toEqual([{ type: "text", text, textSignature: JSON.stringify({ v: 1, id: "item_native" }) }]);
    for (const secret of f.secrets.values()) expect(JSON.stringify(entries)).not.toContain(secret);
    await opened.close();
    const stored = (await readFile(databaseFile)).toString("utf8");
    for (const secret of f.secrets.values()) expect(stored).not.toContain(secret);
  }, 120_000);

  it("uses native factories/SDK parsers for every audited chat route and TypeSafe; exports metadata only", async () => {
    const f = await fixture();
    for (const route of routes) {
      await f.approve(route.id);
      const model = f.model(route.id, route.api); f.use(route, model.id);
      expect(await f.host.models.getAuth(model)).toEqual({ auth: { mode: "host-transport" }, source: "host transport" });
      expect(await f.host.models.checkAuth(route.id)).toEqual({ type: "api_key", source: "host transport" });
      const provider = f.host.models.getProvider(route.id);
      expect(provider?.refreshModels).toBeUndefined();
      expect(await provider?.auth.apiKey?.resolve({ ctx: { env: async () => undefined, fileExists: async () => false }, signal: new AbortController().signal })).toEqual({ auth: { mode: "host-transport" }, source: "host transport" });
      // Exercise both complete families; only OpenAI retries in this fixture.
      const before = f.requests.length;
      if (route.id === "openai") f.retry();
      const result = await f.host.models.completeSimple(model, context, { transport: "auto", maxRetries: 1,
        transformHeaders: async headers => { expect(headers).toEqual({}); return {}; },
        onPayload: payload => { for (const secret of f.secrets.values()) expect(JSON.stringify(payload)).not.toContain(secret); },
        onResponse: response => { for (const secret of f.secrets.values()) expect(JSON.stringify(response)).not.toContain(secret); },
      });
      expect(result.stopReason).toBe("stop");
      expect(f.requests).toHaveLength(before + (route.id === "openai" ? 2 : 1));
      expect(result.content.filter(part => part.type === "text").map(part => part.text).join("")).toBe(text);
      const full = await f.host.models.complete(model, context, { transport: "sse" });
      expect(full.stopReason).toBe("stop");
      expect(full.content.filter(part => part.type === "text").map(part => part.text).join("")).toBe(text);
      const afterInference = f.requests.length;
      const refresh = await f.host.models.refresh({ providers: [route.id], allowNetwork: true });
      expect(refresh.errors.size).toBe(0);
      expect(f.requests).toHaveLength(afterInference);
      expect((await f.host.models.getAvailable(route.id)).length).toBeGreaterThan(0);
    }
    await f.approve("typesafe");
    const classifier = f.host.models.getModelsOfType("classifier", "typesafe")[0];
    if (!classifier) throw new Error("TypeSafe catalogue absent");
    f.use({ id: "typesafe", api: classifier.api, endpoint: "https://api.typesafe.ai/v1/systemone" }, classifier.id);
    const questions: ClassifierContext = { state: { command: "read-only" }, questions: { allowed: { type: "bool", instructions: "Is read-only?", criteria: { true: "Read", false: "Write" } } } };
    const classified = await f.host.models.classify(classifier, questions);
    expect(classified.stopReason).toBe("stop");
    expect(classified.answers.allowed).toEqual({ type: "bool", probability: 0.95 });
    expect(f.credentials.reads).toEqual([]);
    const ciphertext = await readFile(f.paths.vaultFile, "utf8");
    for (const secret of f.secrets.values()) {
      expect(ciphertext).not.toContain(secret);
      expect(JSON.stringify(f.config.privateCredentialSelections())).not.toContain(secret);
    }
  }, 180_000);

  it("retains one task scope across calls and denies lock/unlock/reapproval without reacquisition", async () => {
    const f = await fixture(); await f.approve("openai");
    const model = f.model(); f.use(routes[0], model.id);
    const task = await f.host.beginModelOperation({ model: { provider: model.provider, modelId: model.id } });
    cleanups.push(() => task.dispose());
    expect(Object.keys(task).sort()).toEqual(["assertCurrent", "assertFresh", "dispose", "models", "signal"]);
    expect(Object.isFrozen(task.models)).toBe(true);
    expect("setProvider" in task.models).toBe(false);
    const accepted = await task.models.completeSimple(model, context);
    expect(accepted.stopReason).toBe("stop");
    await task.assertFresh();
    const before = f.requests.length;
    await f.vault.lock(); await f.vault.unlockWithPassword(f.password, (await f.vault.status()).epoch); await f.approve("openai");
    await expect(task.assertFresh()).rejects.toThrow();
    expect((await task.models.completeSimple(model, context)).stopReason).not.toBe("stop");
    // A disposed task view must never dispatch again.
    expect(f.requests).toHaveLength(before);
    expect(accepted.content.filter(part => part.type === "text").map(part => part.text).join("")).toBe(text);
    const next = await f.host.models.completeSimple(f.model(), context);
    expect(next.stopReason).toBe("stop");
    expect(f.requests).toHaveLength(before + 1);
    const revoked = await f.host.beginModelOperation({ model: { provider: model.provider, modelId: model.id } });
    cleanups.push(() => revoked.dispose());
    const entry = (await f.vault.list()).entries.find(entry => entry.key === "openai.api_key");
    if (!entry) throw new Error("Vault entry absent");
    await f.vault.revokeUses(entry.id, (await f.vault.status()).revision);
    await f.approve("openai");
    await expect(revoked.assertFresh()).rejects.toThrow();
    expect((await revoked.models.completeSimple(model, context)).stopReason).not.toBe("stop");
    expect(f.requests).toHaveLength(before + 1);
    const deadline = await f.host.beginModelOperation({ model: { provider: model.provider, modelId: model.id }, lifetimeMs: 50 });
    cleanups.push(() => deadline.dispose());
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(deadline.signal.aborted).toBe(true);
    expect(() => deadline.assertCurrent()).toThrow();
  }, 120_000);

  it("fences a blocked hook, terminal buffering, replacement and selected override denial", async () => {
    const f = await fixture(); await f.approve("openai");
    const model = f.model(); f.use(routes[0], model.id);
    const entered = gate(), resume = gate();
    const pending = f.host.models.completeSimple(model, context, { onResponse: async () => { entered.resolve(); await resume.promise; } });
    await entered.promise;
    await f.vault.lock(); resume.resolve();
    expect((await pending).stopReason).not.toBe("stop");
    await f.vault.unlockWithPassword(f.password, (await f.vault.status()).epoch); await f.approve("openai");
    const count = f.requests.length;
    for (const options of [
      { transport: "websocket" as const }, { headers: { authorization: "caller-owned" } },
      { fetch: f.network }, { transformHeaders: async () => ({ "x-extra": "not-approved" }) },
    ]) expect((await f.host.models.completeSimple(model, context, options)).stopReason).not.toBe("stop");
    expect(f.requests).toHaveLength(count);
    const eventsDone = gate();
    const stream = f.host.models.streamSimple(model, context, { onProviderStreamEvent: async event => {
      if (typeof event === "object" && event !== null && "type" in event && event.type === "response.completed") eventsDone.resolve();
    } });
    await eventsDone.promise;
    // Let the native parser enqueue done without accepting it as a consumer.
    await new Promise(resolve => setTimeout(resolve, 0));
    await f.vault.lock();
    expect((await stream.result()).stopReason).not.toBe("stop");
    await f.vault.unlockWithPassword(f.password, (await f.vault.status()).epoch); await f.approve("openai");
    f.host.setProvider(openaiProvider());
    expect((await f.host.models.completeSimple(model, context)).stopReason).not.toBe("stop");
    expect(f.requests).toHaveLength(count + 1);
  }, 120_000);

  it("preserves real legacy API-key and unexpired OAuth resolution, but a selected denial never reads that store", async () => {
    const f = await fixture();
    const key = randomBytes(32).toString("hex");
    await f.credentials.modify("openai", async () => ({ type: "api_key", key }));
    f.secrets.set("openai", key);
    const model = f.model(); f.use(routes[0], model.id);
    const retained = f.host.models.getProvider("openai");
    const legacyTask = await f.host.beginModelOperation({ model: { provider: "openai", modelId: model.id } });
    cleanups.push(() => legacyTask.dispose());
    legacyTask.models.getAllModels(); // enumeration must not capture unrelated admissions
    f.config.setPrivateCredentialSelection(f.auth.slot("mistral"), "{{not.granted}}", f.config.privateCredentialSelections().revision);
    await legacyTask.assertFresh();
    f.config.setPrivateCredentialSelection(f.auth.slot("mistral"), undefined, f.config.privateCredentialSelections().revision);
    await legacyTask.assertFresh();
    legacyTask.dispose();
    const legacy = await f.host.models.completeSimple(model, context, { fetch: f.network });
    expect(legacy.stopReason).toBe("stop");
    expect(f.credentials.reads).toContain("openai");
    // A non-Vault-native provider still uses the actual native legacy collection.
    const groq = f.host.models.getModels("groq")[0];
    if (!groq) throw new Error("Native Groq catalogue absent");
    const groqKey = randomBytes(32).toString("hex");
    await f.credentials.modify("groq", async () => ({ type: "api_key", key: groqKey }));
    f.secrets.set("groq", groqKey);
    f.use({ id: "groq", api: groq.api, endpoint: `${groq.baseUrl.replace(/\/+$/u, "")}/chat/completions` }, groq.id);
    expect((await f.host.models.completeSimple(groq, context, { fetch: f.network })).stopReason).toBe("stop");
    expect(f.credentials.reads).toContain("groq");
    f.use(routes[0], model.id);
    const access = randomBytes(32).toString("hex"), refresh = randomBytes(32).toString("hex");
    await f.credentials.modify("openai", async () => ({ type: "oauth", access, refresh, expires: Date.now() + 3_600_000 }));
    expect(await f.host.models.getAuth("openai")).toMatchObject({ auth: { apiKey: access }, source: "OAuth" });
    const count = f.credentials.reads.length;
    f.config.setPrivateCredentialSelection(f.auth.slot("openai"), "{{missing.key}}", f.config.privateCredentialSelections().revision);
    const rejected = await f.host.models.completeSimple(model, context, { fetch: f.network });
    expect(rejected.stopReason).not.toBe("stop");
    await expect(f.host.models.getAuth("openai")).rejects.toThrow();
    await expect(retained?.auth.apiKey?.resolve({ ctx: { env: async () => key, fileExists: async () => false }, signal: new AbortController().signal })).rejects.toThrow();
    expect(f.credentials.reads).toHaveLength(count);
    expect(f.requests).toHaveLength(2);
    expect(await f.credentials.read("openai")).toMatchObject({ type: "oauth", access, refresh });
  }, 120_000);

  it("leaves an unused tool owner unmarked, then persists first use once before real private capture", async () => {
    const f = await fixture(); await f.approve("openai"); await f.approve("anthropic");
    await f.slots.metadata(f.auth.slot("openai"));
    const entered = gate(), resume = gate(); let marks = 0;
    const baseline = f.vault.boundUseCalls;
    const task = await f.host.beginModelOperation({ beforeUse: async () => { marks++; entered.resolve(); await resume.promise; } });
    cleanups.push(() => task.dispose());
    const model = task.models.getModel("openai", f.model().id);
    if (!model) throw new Error("Native model absent");
    task.models.getAllModels();
    expect(await task.models.getAuth(model)).toEqual({ auth: { mode: "host-transport" }, source: "host transport" });
    await task.models.checkAuth("openai"); await task.models.getAvailable("openai");
    expect(marks).toBe(0); expect(f.vault.boundUseCalls).toBe(baseline);
    f.use(routes[0], model.id);
    const request = { messages: [{ role: "user" as const, content: "first-before", timestamp: 0 }] };
    const options: ModelsSimpleStreamOptions = { maxRetries: 0, metadata: { label: "before" } };
    const pending = task.models.completeSimple(model, request, options);
    await entered.promise;
    expect(marks).toBe(1); expect(f.vault.boundUseCalls).toBe(baseline);
    expect(f.credentials.reads).toEqual([]); expect(f.requests).toHaveLength(0);
    model.provider = "mistral"; model.baseUrl = "https://changed.invalid";
    request.messages[0]!.content = "first-after";
    options.headers = { authorization: "caller mutation must not be observed" };
    resume.resolve();
    expect((await pending).stopReason).toBe("stop");
    expect(f.requests[0]?.body).toContain("first-before");
    expect(f.requests[0]?.body).not.toContain("first-after");
    expect(f.vault.boundUseCalls).toBe(baseline + 2); // original outer + physical HTTP
    expect((await task.models.completeSimple(f.model(), context)).stopReason).toBe("stop");
    const auxiliary = f.model("anthropic", "anthropic-messages"); f.use(routes[1], auxiliary.id);
    expect((await task.models.completeSimple(auxiliary, context)).stopReason).toBe("stop");
    expect(marks).toBe(1); expect(f.vault.boundUseCalls).toBe(baseline + 5);
  }, 120_000);

  it("starts the authority deadline on first use, not while an empty task waits or reads metadata", async () => {
    const f = await fixture(); await f.approve("openai");
    let markers = 0;
    const entered = gate();
    const operation = await f.host.beginModelOperation({ lifetimeMs: 20, beforeUse: async () => { markers++; entered.resolve(); } });
    cleanups.push(() => operation.dispose());
    expect(operation.models.getModels("openai").length).toBeGreaterThan(0);
    expect((await operation.models.getAuth("openai"))?.auth).toEqual({ mode: "host-transport" });
    await new Promise(resolve => setTimeout(resolve, 35));
    operation.assertCurrent();
    expect(operation.signal.aborted).toBe(false);
    expect(markers).toBe(0); expect(f.vault.boundUseCalls).toBe(0);
    const model = f.model(); f.use(routes[0], model.id);
    const pending = operation.models.completeSimple(model, context);
    await entered.promise;
    expect(markers).toBe(1);
    await new Promise(resolve => setTimeout(resolve, 35));
    expect(operation.signal.aborted).toBe(true);
    expect(() => operation.assertCurrent()).toThrow();
    await pending; // An already-consumed response is not retroactively retracted.
    const requests = f.requests.length;
    expect((await operation.models.completeSimple(model, context)).stopReason).not.toBe("stop");
    expect(f.requests).toHaveLength(requests);
  }, 120_000);

  it("pins eager initial admission before marker persistence and rejects a ready A→legacy→A epoch", async () => {
    const f = await fixture(); await f.approve("openai");
    const model = f.model(); f.use(routes[0], model.id);
    const entered = gate(), resume = gate(); let marks = 0;
    const baseline = f.vault.boundUseCalls;
    const pending = f.host.beginModelOperation({ model: { provider: "openai", modelId: model.id },
      beforeUse: async () => { marks++; entered.resolve(); await resume.promise; },
    });
    const rejected = expect(pending).rejects.toThrow();
    await entered.promise;
    expect(marks).toBe(1); expect(f.vault.boundUseCalls).toBe(baseline);
    const slot = f.auth.slot("openai");
    f.config.setPrivateCredentialSelection(slot, undefined, f.config.privateCredentialSelections().revision);
    f.config.setPrivateCredentialSelection(slot, "{{openai.api_key}}", f.config.privateCredentialSelections().revision);
    expect((await f.slots.metadata(slot)).status).toBe("ready");
    resume.resolve(); await rejected;
    expect(f.vault.boundUseCalls).toBe(baseline);
    expect(f.requests).toHaveLength(0); expect(f.credentials.reads).toEqual([]);
    // A NEW owner remains valid; the rejected owner must not reacquire it.
    expect((await f.host.models.completeSimple(model, context)).stopReason).toBe("stop");
    expect(marks).toBe(1);
  }, 120_000);

  it("poisons a rejected first-use marker before any provider or private authority can be used", async () => {
    const f = await fixture(); await f.approve("openai");
    const model = f.model(); f.use(routes[0], model.id);
    let marks = 0; const baseline = f.vault.boundUseCalls;
    const task = await f.host.beginModelOperation({ beforeUse: async () => { marks++; throw new Error("marker refused"); } });
    cleanups.push(() => task.dispose());
    expect((await task.models.completeSimple(model, context)).stopReason).not.toBe("stop");
    expect(task.signal.aborted).toBe(true);
    expect((await task.models.completeSimple(model, context)).stopReason).not.toBe("stop");
    await expect(task.assertFresh()).rejects.toThrow();
    expect(marks).toBe(1); expect(f.vault.boundUseCalls).toBe(baseline);
    expect(f.requests).toHaveLength(0); expect(f.credentials.reads).toEqual([]);
    expect((await f.host.models.completeSimple(model, context)).stopReason).toBe("stop");
  }, 120_000);

  it("pins legacy getAuth and image model/context/options before their first-use wait", async () => {
    const f = await fixture(); const entered = gate(), resume = gate();
    const key = randomBytes(32).toString("hex");
    await f.credentials.modify("openai", async () => ({ type: "api_key", key }));
    const task = await f.host.beginModelOperation({ beforeUse: async () => { entered.resolve(); await resume.promise; } });
    cleanups.push(() => task.dispose());
    const model = f.model();
    const pending = task.models.getAuth(model);
    await entered.promise; expect(f.credentials.reads).toEqual([]);
    model.provider = "groq"; model.baseUrl = "https://changed.invalid";
    resume.resolve();
    expect(await pending).toMatchObject({ auth: { apiKey: key } });
    expect(f.credentials.reads.every(id => id === "openai")).toBe(true);
    task.dispose();
    const image = structuredClone(f.host.models.getModelsOfType("image", "openrouter")[0]);
    if (!image) throw new Error("Native image model absent");
    const imageKey = randomBytes(32).toString("hex");
    await f.credentials.modify("openrouter", async () => ({ type: "api_key", key: imageKey }));
    f.secrets.set("openrouter", imageKey);
    f.use({ id: "openrouter", api: image.api, endpoint: `${image.baseUrl.replace(/\/+$/u, "")}/chat/completions` }, image.id);
    const imageEntered = gate(), imageResume = gate();
    const images = await f.host.beginModelOperation({ beforeUse: async () => { imageEntered.resolve(); await imageResume.promise; } });
    cleanups.push(() => images.dispose());
    const input = { input: [{ type: "text" as const, text: "image-before" }] };
    const options = { fetch: f.network, headers: { "x-fixture": "before" } };
    const generated = images.models.generateImages(image, input, options);
    await imageEntered.promise;
    expect(f.requests).toHaveLength(0);
    image.provider = "openai"; image.baseUrl = "https://changed.invalid";
    input.input[0]!.text = "image-after"; options.headers["x-fixture"] = "after";
    imageResume.resolve();
    const result = await generated;
    expect(result.stopReason).toBe("stop"); expect(result.provider).toBe("openrouter");
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]?.body).toContain("image-before"); expect(f.requests[0]?.body).not.toContain("image-after");
    expect(f.requests[0]?.fixtureHeader).toBe("before");
    expect(f.vault.boundUseCalls).toBe(0);
  }, 120_000);

  it("retires legacy account epochs after explicit native login/logout/reload without retiring native factory authority", async () => {
    const f = await fixture(); const model = f.model(); f.use(routes[0], model.id);
    const original = randomBytes(32).toString("hex");
    await f.credentials.modify("openai", async () => ({ type: "api_key", key: original }));
    f.secrets.set("openai", original);
    const first = await f.host.beginModelOperation({ model: { provider: "openai", modelId: model.id } });
    cleanups.push(() => first.dispose());
    const accepted = await first.models.completeSimple(model, context, { fetch: f.network });
    expect(accepted.stopReason).toBe("stop");
    const markerEntered = gate(), markerResume = gate();
    const waiting = await f.host.beginModelOperation({ beforeUse: async () => { markerEntered.resolve(); await markerResume.promise; } });
    cleanups.push(() => waiting.dispose()); cleanups.push(() => markerResume.resolve());
    const waitingRequest = waiting.models.completeSimple(model, context, { fetch: f.network });
    await markerEntered.promise;
    const next = randomBytes(32).toString("hex"); let prompts = 0;
    // Actual native API-key login, not an OAuth launch or provider-auth request.
    const credential = await f.host.models.login("openai", "api_key", {
      prompt: async prompt => { expect(prompt.type).toBe("secret"); prompts++; return next; },
      notify: () => { throw new Error("Unexpected native OAuth interaction"); },
    });
    expect(credential).toEqual({ type: "api_key", key: next }); expect(prompts).toBe(1);
    expect(first.signal.aborted).toBe(true); await expect(first.assertFresh()).rejects.toThrow();
    f.secrets.set("openai", next);
    markerResume.resolve();
    expect((await waitingRequest).stopReason).not.toBe("stop");
    expect(waiting.signal.aborted).toBe(true);
    expect(f.requests).toHaveLength(1); // pending marker cannot capture the new account
    const afterLogin = f.requests.length;
    expect((await first.models.completeSimple(model, context, { fetch: f.network })).stopReason).not.toBe("stop");
    expect(f.requests).toHaveLength(afterLogin);
    expect((await f.host.models.completeSimple(model, context, { fetch: f.network })).stopReason).toBe("stop");
    expect(accepted.content.filter(part => part.type === "text").map(part => part.text).join("")).toBe(text);

    const loggedIn = await f.host.beginModelOperation({ model: { provider: "openai", modelId: model.id } });
    cleanups.push(() => loggedIn.dispose());
    const ambient = randomBytes(32).toString("hex");
    f.ambient.set("OPENAI_API_KEY", ambient); f.secrets.set("openai", ambient);
    // Successful scoped logout returns normally, THEN its own parent is revoked.
    await expect(loggedIn.models.logout("openai")).resolves.toBeUndefined();
    expect(loggedIn.signal.aborted).toBe(true);
    expect(await f.credentials.read("openai")).toBeUndefined();
    const afterLogout = f.requests.length;
    expect((await loggedIn.models.completeSimple(model, context, { fetch: f.network })).stopReason).not.toBe("stop");
    expect(f.requests).toHaveLength(afterLogout); // old owner cannot fall back to ambient
    expect((await f.host.models.completeSimple(model, context, { fetch: f.network })).stopReason).toBe("stop");

    const reloaded = await f.host.beginModelOperation({ model: { provider: "openai", modelId: model.id } });
    cleanups.push(() => reloaded.dispose());
    const external = randomBytes(32).toString("hex");
    await f.credentials.modify("openai", async () => ({ type: "api_key", key: external }));
    f.host.credentialChanged("openai"); f.secrets.set("openai", external);
    expect(reloaded.signal.aborted).toBe(true);
    const afterReload = f.requests.length;
    expect((await reloaded.models.completeSimple(model, context, { fetch: f.network })).stopReason).not.toBe("stop");
    expect(f.requests).toHaveLength(afterReload);
    expect((await f.host.models.completeSimple(model, context, { fetch: f.network })).stopReason).toBe("stop");

    await f.approve("openai");
    expect(await f.host.models.getAuth(f.model())).toEqual({ auth: { mode: "host-transport" }, source: "host transport" });
    const selected = await f.host.beginModelOperation({ model: { provider: "openai", modelId: model.id } });
    cleanups.push(() => selected.dispose());
    // Editing the inactive legacy store does not revoke an active Vault grant.
    await f.credentials.modify("openai", async () => ({ type: "api_key", key: randomBytes(32).toString("hex") }));
    f.host.credentialChanged("openai");
    await selected.assertFresh(); expect(selected.signal.aborted).toBe(false);
    expect((await selected.models.completeSimple(f.model(), context)).stopReason).toBe("stop");
  }, 120_000);
});
