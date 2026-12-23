// UNRUN. Supplemental native SDK conformance fixture, NOT a product permission
// recovery fixture. Actual SQLite/Harness/Models/NativePrivateAuthority. Only the
// model provider is synthetic. The harmless gated tool has no synthetic grant.
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { openNodeSqliteStorage } from "@promi/runtime/node";
import { Harness, createRegistry, defineExtension, defineTool, GenerationTask, hook, context,
  type GenerationHooks, type Storage, type TaskId, type TaskRecord, type JsonValue, type BeginModelOperation } from "@promi/runtime/native";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";

export const bg = context.BACKGROUND_CONTEXT;
export function gate() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { resolve, promise }; }
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
type NativeTask = TaskRecord<JsonValue, JsonValue, JsonValue>;
export async function admissionFixture(options: { tools?: boolean; sequential?: boolean; unoffered?: boolean; hooks?: Partial<GenerationHooks> } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "promi-generation-admission-")));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const paths = createAppPaths({ home: join(directory, "home"), env: { PROMI_PROFILE_HOME: join(directory, "profile"), PROMI_PLUGIN_DIRS: join(directory, "none") } });
  for (const path of requiredDirectories(paths)) await mkdir(path, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanups.push(() => config.close());
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(async () => { throw new Error("No HTTP in synthetic native fixture"); }));
  const native = new NativeModels(new NativeModelAuth(config, slots), { authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanups.push(() => native.close());
  const faux = fauxProvider({ tokensPerSecond: Infinity }); native.setProvider(faux.provider);
  const toolEntered = gate(), toolRelease = gate();
  let executed = 0;
  const tool = defineTool({ name: "scratch_gate", description: "Harmless native lifecycle test barrier", replay: "safe",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_args, _api, ctx) { executed++; toolEntered.resolve(); await context.awaitWithContext(toolRelease.promise, ctx); return { output: [{ type: "text", text: "NATIVE_TOOL_DONE" }] }; },
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: "test.native-generation-admission", tools: [tool], hooks: [hook(GenerationTask, options.hooks ?? {})] }));
  const owners: { input: BeginModelOperation; owner: Awaited<ReturnType<NativePrivateAuthority["beginModelOperation"]>>; events: string[] }[] = [];
  let beforeStore: ((batches: Parameters<Storage["commit"]>[0]) => Promise<void> | void) | undefined;
  const file = join(directory, "native.sqlite");
  async function boot() {
    const storage = await openNodeSqliteStorage(file);
    const privateAuthority = new NativePrivateAuthority(native);
    const wrapped = new Proxy(storage, { get(target, name) {
      if (name === "commit") return async (...args: Parameters<Storage["commit"]>) => { await beforeStore?.(args[0]); return target.commit(...args); };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const harness = await Harness.open(wrapped, { models: native.models, registry, modelOperationLifetimeMs: 1000,
      settings: { toolExecution: options.sequential ? "sequential" : "parallel" },
      beginModelOperation: async input => {
        const owner = await privateAuthority.beginModelOperation(input); // original 1000ms, no override or renewal
        const events: string[] = []; owners.push({ input, owner, events });
        return { models: owner.models, signal: owner.signal,
          assertCurrent() { owner.assertCurrent(); events.push("current"); },
          async assertFresh() { await owner.assertFresh(); events.push("fresh"); },
          dispose() { events.push("dispose"); owner.dispose(); events.push("disposed"); },
        };
      },
    }, bg);
    const model = native.models.getModels(faux.provider.id)[0];
    if (!model) throw new Error("Synthetic native chat model missing");
    const conversation = await harness.root(bg, { agent: { model: { provider: model.provider, modelId: model.id } } });
    let closed: Promise<void> | undefined;
    const close = () => closed ??= harness.close(bg).finally(() => privateAuthority.close());
    cleanups.push(close);
    return { harness, conversation, close, privateAuthority };
  }
  let current = await boot();
  cleanups.push(() => { toolRelease.resolve(); });
  const start = async () => {
    const response = fauxAssistantMessage(fauxToolCall("scratch_gate", {}, { id: "native-first" }), { stopReason: "toolUse" });
    if (options.sequential) {
      if (options.unoffered) response.content.push(fauxToolCall("not_offered", {}, { id: "native-unoffered" }));
      response.content.push(fauxToolCall("scratch_gate", {}, { id: "native-last" }));
    }
    faux.setResponses(options.tools ? [response, fauxAssistantMessage("NATIVE_FRESH_ANSWER")] : [fauxAssistantMessage("NATIVE_ACCEPTED_ANSWER")]);
    const submission = await current.conversation.submit({ type: "input", content: "Synthetic native lifecycle request" }, bg);
    const result = submission.wait(bg); void result.catch(() => {});
    return { submission, result };
  };
  async function generation(id?: TaskId) {
    const selected = id ?? owners.find(o => o.input.purpose === "generation")?.input.taskId;
    if (selected === undefined) throw new Error("Real generation factory not observed");
    const record = await current.harness.getTask(selected, bg);
    if (!record) throw new Error("Native generation missing");
    return record;
  }
  return { native, faux, registry, owners, toolEntered, toolRelease, start, generation,
    get current() { return current; }, get executed() { return executed; },
    originalOwner() {
      const original = owners.find(o => o.input.purpose === "generation");
      if (!original) throw new Error("Actual original generation factory was not observed");
      return original;
    },
    beforeStore(fn: typeof beforeStore) { beforeStore = fn; },
    async reopen() { await current.close(); beforeStore = undefined; current = await boot(); return current; },
    // Deliberate offline trusted-storage corruption/migration test setup, NOT a public
    // task grant API. Uses actual native records/keys and real SQLite commit receipt.
    async rewriteClosedTask(id: TaskId, transform: (record: NativeTask) => NativeTask) {
      await current.close();
      const storage = await openNodeSqliteStorage(file);
      try {
        const original = await storage.task(id, bg);
        if (!original) throw new Error("Original native task absent");
        await storage.commit([[{ type: "task", value: transform(original) }]], () => {}, bg);
      } finally { await storage.close(bg); }
    },
  };
}
