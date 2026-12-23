// UNRUN. Deterministic helper tests over real native registry/lifecycle and resource files.
// App workflow evidence belongs to native-todo-workflow.e2e.mjs, not these isolated units.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { context, MemoryStorage } from "@promi/runtime/native";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { nativePluginConsent, nativePluginPublicationBarrier } from "../src/core/system/plugins/composition.js";
import { NativeSkillCatalog } from "../src/core/prompts/skills.js";
import { NativePromptTemplateCatalog } from "../src/core/prompts/prompt-templates.js";
import { createNativePluginResources } from "../src/core/system/plugins/resources.js";
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
it("waits for running work with admissions open, then holds them only across publication, resources and rebind", async () => {
  const lifecycle = new LifecycleGate(), runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "test" }) });
  cleanup.push(() => runtime.close());
  const entered = gate(), release = gate(), order: string[] = [];
  const accepted = lifecycle.enter("accepted setup");
  const barrier = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime,
    refreshResources: async () => { expect(lifecycle.accepting).toBe(false); order.push("resources"); },
    rebind: async () => { order.push("rebind"); entered.release(); await release.promise; },
  });
  const work = barrier(async () => { expect(lifecycle.accepting).toBe(false); expect((await runtime.engine.inspect(context.BACKGROUND_CONTEXT)).tasks).toEqual([]); order.push("publish"); });
  await new Promise(resolve => setTimeout(resolve, 20));
  // Waiting for running work never turns new work away.
  const race = lifecycle.enter("race"); expect(lifecycle.accepting).toBe(true); expect(order).toEqual([]);
  accepted.release(); await new Promise(resolve => setTimeout(resolve, 20)); expect(order).toEqual([]);
  race.release(); await entered.promise;
  expect(order).toEqual(["publish", "resources", "rebind"]); expect(() => lifecycle.assertAdmission()).toThrow();
  release.release(); await work; expect(lifecycle.accepting).toBe(true);
});
it("does not reopen admissions after partial publication/rebind failure", async () => {
  const lifecycle = new LifecycleGate(), runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "test" }) });
  cleanup.push(() => runtime.close());
  const barrier = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime, refreshResources: async () => {}, rebind: async () => { throw new Error("Rebind failed"); } });
  await expect(barrier(async () => {})).rejects.toThrow("Rebind failed"); expect(lifecycle.accepting).toBe(false);
  // Turned-away requests say what happened and how to recover.
  expect(() => lifecycle.assertAdmission()).toThrow(/finish applying a plugin change.*Reload resources in Settings/);
});
it("requires a real broker confirmation for exact code and never treats denial or startup as consent", async () => {
  const interactions = new InteractionBroker(); cleanup.push(() => interactions.close()); let ready = false;
  const consent = nativePluginConsent({ interactions, sessionId: () => "settings-chat", ready: () => ready });
  const source = { plugin: "example", root: "/approved/root", digest: "a", identity: "native:a", revision: "one", epoch: 1 };
  expect(await consent(source)).toBe(false); expect(interactions.snapshot()).toEqual([]); ready = true;
  const denied = consent(source), first = interactions.snapshot()[0]; if (!first) throw new Error("No actual approval request");
  interactions.respond({ interactionId: first.id, kind: "confirm", confirmed: false }); expect(await denied).toBe(false);
  const allowed = consent(source), second = interactions.snapshot()[0]; if (!second) throw new Error("No actual approval request");
  interactions.respond({ interactionId: second.id, kind: "confirm", confirmed: true }); expect(await allowed).toBe(true);
  expect(await consent({ ...source, revision: "reload", epoch: 2 })).toBe(true);
  const changed = consent({ ...source, digest: "b" }), third = interactions.snapshot()[0]; if (!third) throw new Error("Changed code was not reapproved");
  interactions.respond({ interactionId: third.id, kind: "cancel" }); expect(await changed).toBe(false);
});
it("composes real commands/templates/skills, completes insertions and rejects stale/forged choices", async () => {
  const root = mkdtempSync(join(tmpdir(), "native-plugin-resources-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const skillsRoot = join(root, "skills"), templatesRoot = join(root, "prompts"); mkdirSync(join(skillsRoot, "plan"), { recursive: true }); mkdirSync(templatesRoot);
  writeFileSync(join(skillsRoot, "plan/SKILL.md"), "---\nname: plan\ndescription: Make a durable plan\n---\nPlan carefully.");
  writeFileSync(join(templatesRoot, "summarize.md"), "---\ndescription: Summarize a topic\ninterrupt: true\n---\nSummarize $1.");
  writeFileSync(join(templatesRoot, "display.md"), "Do not override the host command.");
  const skills = new NativeSkillCatalog(skillsRoot), templates = new NativePromptTemplateCatalog({ profileRoots: [{ path: templatesRoot }] });
  const resources = createNativePluginResources({ catalogues: { skills, templates }, commands: () => [{ name: "display", description: "Display mode", source: "command" }],
    selection: () => ({ allowedSkillFiles: new Set(skills.readableFilePaths()), allowedTemplateFiles: new Set(templates.snapshot().map(t => t.filePath)), reservedCommands: new Set() }),
  });
  expect(resources.commands("root").map(c => [c.name, c.source])).toEqual([["display", "command"], ["skill:plan", "skill"], ["summarize", "prompt"]].sort((a, b) => a[0]!.localeCompare(b[0]!)));
  expect(resources.completions("root", "display", "s")).toEqual([{ value: "simple", label: "simple" }]);
  expect(resources.expand("root", "/summarize weather")).toMatchObject({ kind: "prompt", text: "Summarize weather.", interrupt: true });
  expect(resources.expand("root", "/skill:plan now")).toMatchObject({ kind: "skill", authority: "user-data" });
  const result = resources.suggestions("root", { text: "/sum", cursor: 4 }); const item = result.items[0]; if (!item) throw new Error("No template suggestion");
  expect(resources.complete("root", { text: "/sum", cursor: 4, ...result, item })).toEqual({ text: "/summarize ", cursor: 11 });
  skills.update("plan", { enabled: false });
  expect(() => resources.complete("root", { text: "/sum", cursor: 4, ...result, item })).toThrow(/changed/);
  expect(() => resources.expand("root", "/skill:plan")).toThrow(/disabled/);
});
