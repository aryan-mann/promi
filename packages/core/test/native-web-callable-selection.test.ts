// UNRUN. Isolated selection unit using the REAL native document/registry/Harness.
// Not a claim of normal-application, credential or child-policy integration coverage.
import { expect, it } from "vitest";
import { AgentDoc, Harness, MemoryStorage, configure, context, createRegistry, defineExtension, defineTool } from "@promi/runtime/native";
import { createModels } from "@promi/runtime/models";
import { applyModelLimitedToolSelection } from "../src/core/system/plugins/tool-model-filters.js";
const applyNativeWebCallableSelection = (tx: Parameters<typeof applyModelLimitedToolSelection>[0], id: Parameters<typeof applyModelLimitedToolSelection>[1], selection: Parameters<typeof applyModelLimitedToolSelection>[2]) => applyModelLimitedToolSelection(tx, id, selection, ["url_context"]);
const bg = context.BACKGROUND_CONTEXT;
const tool = (name: string) => defineTool({ name, description: name, parameters: { type: "object", properties: {} }, execute: async () => ({ output: [{ type: "text" as const, text: name }] }) });
it("changes only the root URL callable filter and retains learned/deferred modelTools", async () => {
  const read = tool("read"), url = tool("url_context"), learned = tool("learned");
  const registry = createRegistry(); registry.install(defineExtension({ name: "selection-fixture", tools: [read, url, learned] }));
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels() }, bg);
  try {
    const root = await harness.root(bg, { agent: { tools: [read, url, learned], modelTools: { add: [url, learned], remove: [read] } } });
    // Native transaction documents are live proxies, not structuredClone inputs.
    // AgentDoc is JSON state; detach that real state inside its actual transaction.
    const snapshot = () => root.commit(async tx => JSON.parse(JSON.stringify(await tx.doc(AgentDoc, root.id))), bg);
    const before = await snapshot();
    await root.commit(tx => applyNativeWebCallableSelection(tx, root.id, { tools: [read, learned] }), bg);
    expect((await root.agent(bg)).callable.map(t => t.name)).not.toContain("url_context");
    const hidden = await snapshot();
    expect(hidden.modelTools).toEqual(before.modelTools);
    expect(hidden.tools).toEqual(["read", "learned"]);
    await root.commit(tx => applyNativeWebCallableSelection(tx, root.id, { tools: [read, url, learned] }), bg);
    expect((await root.agent(bg)).callable.map(t => t.name)).toContain("url_context");
    const restored = await snapshot();
    expect(restored.modelTools).toEqual(before.modelTools);
    expect(restored.extensions).toEqual(before.extensions);
    // Removal-form filter retains every OTHER exclusion. No modelTools rewrite.
    await root.commit(async tx => {
      await configure(tx, root.id, { tools: { remove: [learned] } });
      await applyNativeWebCallableSelection(tx, root.id, { tools: [read] });
    }, bg);
    expect((await root.agent(bg)).callable.map(t => t.name)).toEqual(["read"]);
    await root.commit(tx => applyNativeWebCallableSelection(tx, root.id, { tools: [read, url] }), bg);
    expect((await root.agent(bg)).callable.map(t => t.name)).toEqual(["read", "url_context"]);
    expect((await snapshot()).modelTools).toEqual(before.modelTools);
  } finally { await harness.close(bg); }
});
