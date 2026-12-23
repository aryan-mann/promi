import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAppPaths } from "@promi/config";
import { openPromiRuntime } from "@promi/runtime/node";
import { context, defineExtension, defineTool, type SetTimer } from "@promi/runtime/native";
import { createSchedules } from "../../runtime/src/schedules";
import { createUntilCodemode, resolveUntilOwner, unattendedDecision } from "../../runtime/src/until-codemode";
import { afterEach, describe, expect, it } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";

const ctx = context.BACKGROUND_CONTEXT;
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
class ObservedVault extends CredentialVault {
  captures = 0;
  override acquireBoundUse(...args: Parameters<CredentialVault["acquireBoundUse"]>) { this.captures++; return super.acquireBoundUse(...args); }
}
class Clock {
  time = 1700000000000;
  timers = new Set<{ at: number; run: () => void }>();
  now = () => this.time;
  setTimer: SetTimer = (run, delay) => { const t = { at: this.time + delay, run }; this.timers.add(t); return () => { this.timers.delete(t); }; };
  advance(ms: number) { this.time += ms; for (const t of [...this.timers]) if (t.at <= this.time) { this.timers.delete(t); t.run(); } }
}

// Kernel integration, not full service acceptance. Real NativePrivateAuthority factory,
// task-owned Models, Vault slots and native marker. ONLY external HTTP is synthetic.
describe("until + actual native private authority (UNRUN)", () => {
  it.each([false, true])("distinguishes read-only private I/O from hidden adapter inference (inference=%s)", async inference => {
    const root = await mkdtemp(join(await realpath(tmpdir()), "promi-until-authority-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
    const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    cleanup.push(() => config.close());
    const secret = randomBytes(32).toString("hex"), clock = new Clock();
    let sends = 0, markers = 0, modelChecks = 0, attempts = 0, factories = 0;
    const network: typeof fetch = async (_input, init) => {
      sends++; expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`);
      return new Response(JSON.stringify({ body: "PRIVATE_HTTP_BODY" }), { headers: { "content-type": "application/json" } });
    };
    const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(network));
    const native = new NativeModels(new NativeModelAuth(config, slots), {
      authContext: { env: async () => undefined, fileExists: async () => false },
    });
    cleanup.push(() => native.close());
    const vault = new ObservedVault({ path: paths.vaultFile }); cleanup.push(() => vault.close());
    await vault.setup(randomBytes(32).toString("hex")); slots.attach(vault);
    const endpoint = "https://private.example.test/read", privateSlot = "mcp:until-read-only";
    slots.define({ slot: privateSlot, title: "Read fixture", source: "until/fixture-v1", supported: true,
      targets: [{ endpoint, header: "authorization", prefix: "Bearer ", methods: ["GET"] }] });
    const entry = await vault.create({ key: "until.key", value: secret, expectedRevision: (await vault.status()).revision });
    async function select(slot: string) {
      const state = await slots.metadata(slot);
      if (state.configRevision === null) throw new Error("Missing slot");
      await slots.select(slot, { action: "select", context: state.context, expectedConfigRevision: state.configRevision,
        targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
        selection: { reference: "{{until.key}}", entryId: entry.id, revision: (await vault.status()).revision } });
    }
    await select(privateSlot);
    await select("model:openai"); // Real builtin native provider admission, not a fake model/provider.
    let opened: Awaited<ReturnType<typeof openPromiRuntime>>;
    const authority = new NativePrivateAuthority(native, { assertModelUse: async taskId => {
      modelChecks++;
      expect((await opened.runtime.engine.getTask(taskId, ctx))?.modelOperation?.used).toBe(true);
      const attendance = await resolveUntilOwner(opened.runtime.engine, taskId, ctx);
      if (attendance.kind !== "interactive") throw new Error("Until inference denied");
    } });
    cleanup.push(() => authority.close());
    const tool = defineTool({ name: "audited_private", description: "Host audited read adapter", replay: "safe",
      parameters: { type: "object", properties: {}, additionalProperties: false }, structuredOutputSchema: { type: "boolean" },
      async execute(_args, api) {
        attempts++;
        const models = api.models.getModels("openai"); expect(models.length).toBeGreaterThan(0);
        expect(vault.captures).toBe(0); // Reading metadata never captures.
        if (inference) {
          // Deliberately hidden from VM globals/discovery: actual audited adapter attempts api.models use.
          // NativeModels fails into an error assistant message; denial need not throw to the adapter.
          const result = await api.models.completeSimple(models[0]!, { messages: [{ role: "user", content: "Forbidden", timestamp: 0 }] });
          expect(["error", "aborted"]).toContain(result.stopReason);
          return { output: [], structuredOutput: true }; // Must NOT survive poisoned authority final guard.
        }
        const operation = await authority.acquire(api.taskId, privateSlot, scope => { factories++; return slots.open(privateSlot, scope); });
        expect(await (await operation.fetch(endpoint, { method: "GET" })).json()).toEqual({ body: "PRIVATE_HTTP_BODY" });
        return { output: [], structuredOutput: true };
      },
    });
    const audited = new Set([tool.name]);
    const until = createUntilCodemode({ version: "private-v1", tools: [...audited], assertSource() {}, async assertArguments() {},
      async sanitizeToolResult(result) {
        if (!result || Array.isArray(result) || typeof result !== "object") throw new Error("Invalid result");
        return { output: [], isError: result.isError === true,
          ...(result.structuredOutput === undefined ? {} : { structuredOutput: result.structuredOutput }), diagnostics: [] };
      }, async sanitizeMachine(value) { return value; },
    });
    cleanup.push(() => until.close());
    const schedules = createSchedules({ checks: { native: until.check } });
    opened = await openPromiRuntime({ databaseFile: join(root, "session.sqlite"), lockDirectory: join(root, "lock") }, {
      models: native.models, now: clock.now, setTimer: clock.setTimer,
      extensions: [until.extension, schedules.extension, defineExtension({ name: "until.private-adapter", tools: [tool] })],
      policy: async (call, _conversation, context, _phase, taskId) => {
        const attendance = await resolveUntilOwner(opened.runtime.engine, taskId, context);
        const root = call.name === "codemode_check" && await until.isIndexedRootCall(taskId, context);
        return { kind: root || unattendedDecision(attendance, call.name, audited) === "unattended" ? "allow" : "deny", revision: "private-v1" };
      },
      beginModelOperation: input => authority.beginModelOperation({ ...input, beforeUse: async () => {
        await input.beforeUse!(); markers++;
      } }),
    });
    cleanup.push(() => opened.close());
    opened.runtime.bindLifecycle(schedules); opened.runtime.bindLifecycle(until);
    const owner = await opened.runtime.create("until-owner");
    const id = await schedules.schedule(owner.id, { kind: "until", requestId: "check", title: "Private check", reminder: "Review",
      at: clock.now() + 1000, everyMs: 300000, timeoutMs: 60000, maxChecks: 1,
      check: "native", version: "private-v1", args: until.prepare("return await tools.audited_private({});") });
    await expect.poll(async () => (await opened.runtime.engine.inspect(ctx)).tasks.find(t => t.record.id === id)?.state.kind).toBe("sleeping");
    clock.advance(1000); await opened.runtime.engine.waitForTask(id, ctx);
    const result = (await schedules.list(owner.id))[0]?.last?.result;
    expect(attempts).toBe(1); expect(markers).toBe(1);
    if (inference) {
      expect(modelChecks).toBe(1); expect(vault.captures).toBe(0); expect(sends).toBe(0); expect(factories).toBe(0);
      expect(result?.status).not.toBe("matched");
    } else {
      expect(modelChecks).toBe(0); expect(sends).toBe(1); expect(factories).toBe(1); expect(vault.captures).toBeGreaterThan(0);
      expect(result?.status).toBe("matched");
    }
  }, 120_000);
});
