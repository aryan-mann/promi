import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { defineExtension } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { openPromiRuntime } from "../src/node";
import { createHostTools } from "../src/tools";

// Registration-only coverage. NOT a Models/root/native-invocation integration proof.
// No backend is executed and no policy allowance is used as source authentication.
it("pins the actual secured core object and rejects replacement and same-object registry ABA", async () => {
  const directory = await mkdtemp(join(tmpdir(), "core-source-registration-"));
  const unavailable = () => { throw new Error("Backend not exercised in registration test"); };
  const core = createHostTools({ resolve: unavailable, bash: unavailable });
  const opened = await openPromiRuntime({ databaseFile: join(directory, "runtime.sqlite"), lockDirectory: join(directory, "lock") }, {
    models: createModels(), extensions: [core], policy: () => ({ kind: "deny", revision: "registration-only" }),
  });
  try {
    const runtime = opened.runtime;
    const conversation = await runtime.create("registration-test");
    const selected = async (name: string) => (await conversation.agent(context)).tools.find(tool => tool.name === name)!;
    const original = core.tools!.find(tool => tool.name === "read")!;
    const effective = await selected("read");
    const lease = runtime.captureCoreRecoveryTool(core, original, effective);
    expect(() => lease.assertCurrent()).not.toThrow();
    expect(() => runtime.captureCoreRecoveryTool(core, original, original)).toThrow();
    const replacement = defineExtension({ name: "plugin.named-read", tools: [{ ...original, execute: unavailable }] });
    runtime.install(replacement);
    expect(() => lease.assertCurrent()).toThrow();
    expect(() => runtime.captureCoreRecoveryTool(core, original, effective)).toThrow();
    runtime.uninstall(replacement);
    const beforeABA = runtime.captureCoreRecoveryTool(core, original, await selected("read"));
    runtime.install({ ...core, tools: core.tools?.map(tool => ({ ...tool })) });
    runtime.install(core);
    expect(beforeABA.signal.aborted).toBe(true);
    expect(() => beforeABA.assertCurrent()).toThrow();
    const fresh = runtime.captureCoreRecoveryTool(core, original, await selected("read"));
    expect(() => fresh.assertCurrent()).not.toThrow();
  } finally {
    await opened.close();
    await rm(directory, { recursive: true, force: true });
  }
});
