import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { EMPTY_TOOL_POLICY_STATE, securitySettingsState, type PluginState } from "@promi/protocol";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { storedSessionSchema } from "../src/core/chats/session-store/stored-session.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativeProductConfigOwner } from "../src/core/system/product-tools/config-owner.js";
import type { ProductCall } from "../src/core/system/product-tools/tool-contracts.js";

// Catalogue boundary units. Real native consent and publication are covered in native-publication-tool-turn.
const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const unused = (): never => { throw new Error("Unexpected owner access"); };
function fixture(kind: "chat" | "profile" = "chat") {
  const home = mkdtempSync(join(tmpdir(), "promi-settings-catalogue-"));
  const config = new ProductConfigStore(createAppPaths({ home, env: {} }), { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => { config.close(); rmSync(home, { recursive: true, force: true }); });
  const row = storedSessionSchema.parse({ id: "one", kind, createdAt: 1, updatedAt: 1, title: "One", sessionFile: "" });
  const plugin: PluginState = {
    id: "sample", name: "Sample", category: "Examples", source: "Local", description: "Sample tool",
    activation: "disabled", enabled: false, installed: true, canDisable: true, preference: "disabled", status: "disabled",
    configuration: { visible: false }, configurationSchema: { type: "object", additionalProperties: false, required: [],
      properties: { visible: { title: "Visible", description: "Show the tool", type: "boolean", default: false } } },
  };
  const preview = { path: home, access: "read" as const };
  const owner = new NativeProductConfigOwner({
    config, store: { get: () => row }, modelSettings: { isAllowed: unused },
    service: {
      get native(): never { return unused(); }, get lifecycle(): never { return unused(); },
      securitySettings: () => securitySettingsState(EMPTY_TOOL_POLICY_STATE), updateSecurityPolicies: unused, hostNote: unused,
      getUserInfo: () => ({ content: "Main only", revision: "a".repeat(64) }), updateUserInfo: unused,
      assertModel: unused, configureChat: unused, pluginStates: () => [plugin], pluginSettingsTarget: id => ({ plugin: id, identity: "fixture" }), validatePluginConfiguration: unused,
      updatePlugin: unused, queueChatChange: unused, listPluginContributions: unused,
      describeChatTrustedDirectories: () => ({ chatTrustedDirectories: [], globalTrustedDirectories: [],
        workspaceDirectory: home, artifactsDirectory: home, chatWorkingDirectory: home, implicitReadOnlyDirectories: [] }),
      previewChatTrustedDirectories: () => ({ added: [{ ...preview }], next: [{ ...preview }], removed: [] }),
      modifyChatTrustedDirectories: unused,
    },
  });
  const call: ProductCall = {
    principal: { role: kind === "profile" ? "main" : "chat", chatId: row.id, taskId: 1, rootTaskId: 1, conversationId: 1,
      interactive: true, temporary: false, automation: false, unattended: false, source: { id: "fixture", fingerprint: "1" } },
    signal: new AbortController().signal, callId: "settings", assertCurrent() {}, async revalidate() {},
  };
  const keys = async (query: string) => z.object({ configs: z.array(z.object({ key: z.string() })) })
    .parse(await owner.read(call, { action: "search", query })).configs.map(entry => entry.key);
  return { owner, config, call, keys, plugin, preview };
}

it("search matches only a setting's own metadata and never opens the chat agent", async () => {
  const { keys } = fixture();
  expect(await keys("  FOLDER   access ")).toEqual(["chat.trusted_directories", "core.subagents"]);
  expect(await keys("directory trust")).toEqual(["chat.trusted_directories"]);
  expect(await keys("folder model chat.model")).toEqual([]);
  expect(await keys("chat.")).toEqual(["chat.model", "chat.thinking", "chat.trusted_directories"]);
  expect(await keys("judge")).toEqual(["core.security"]);
  expect(await keys("examples add-on")).toEqual(["plugin.sample"]);
});

it("keeps direct access, including mutations, within the same scope as discovery", async () => {
  const { owner, call, keys } = fixture();
  for (const config of ["core.personalization", "core.sandbox", " core.sandbox ", "core.private_credentials", "plugin.unknown"]) {
    expect(await keys("")).not.toContain(config);
    await expect(owner.read(call, { action: "describe", config })).rejects.toThrow("Unknown config");
    await expect(owner.read(call, { action: "read", config, operation: "get" })).rejects.toThrow("Unknown config");
    await expect(owner.prepare(call, { config, operation: "replace", input: {} })).rejects.toThrow("Unknown config");
  }
  const main = fixture("profile");
  expect(await main.keys("chat.")).toEqual([]);
  expect(await main.keys("profile")).toEqual(["core.personalization"]);
  const config = "core.personalization";
  expect(await main.owner.read(main.call, { action: "describe", config })).toMatchObject({ value: { content: "Main only" } });
  main.call.principal.role = "chat";
  await expect(main.owner.read(main.call, { action: "describe", config })).rejects.toThrow("Unknown config");
});

it("describes the same validated reads and operations it dispatches, including manifest and non-get reads", async () => {
  const { owner, call, plugin } = fixture();
  for (const config of ["core.security", "chat.trusted_directories", "plugin.sample", "core.credential_routes", "core.timezone"]) {
    const value = await owner.read(call, { action: "read", config, operation: "get" });
    expect(await owner.read(call, { action: "describe", config })).toMatchObject({ value, operations: { reads: { get: { outputSchema: expect.any(Object) } } } });
    await expect(owner.read(call, { action: "read", config, operation: "get", input: { extra: true } })).rejects.toThrow();
    await expect(owner.prepare(call, { config, operation: "constructor", input: {} })).rejects.toThrow("no mutation");
  }
  const routes = "core.credential_routes";
  expect(await owner.read(call, { action: "describe", config: routes })).toMatchObject({ mutations: [], operations: { mutations: {} } });
  await expect(owner.prepare(call, { config: routes, operation: "create", input: {} })).rejects.toThrow("no mutation");
  const config = "plugin.sample";
  expect(await owner.read(call, { action: "describe", config })).toMatchObject({
    operations: { mutations: { configure: { inputSchema: { properties: plugin.configurationSchema?.properties } } } },
  });
  plugin.canDisable = false;
  await expect(owner.prepare(call, { config, operation: "enable", input: {} })).rejects.toThrow("no mutation");
  expect(await owner.read(call, { action: "read", config: "core.credential_routes", operation: "find",
    input: { id: "bcd9c582-c8f5-4720-940e-33fe0ac7012f" } })).toBeNull();
});

it("rejects stale revisions before approval and rechecks documents, folder previews and plugins after it", async () => {
  const { owner, call, config, plugin, preview } = fixture();
  for (const key of ["core.security", "core.timezone", "chat.trusted_directories", "plugin.sample"]) {
    await expect(owner.prepare(call, { config: key, operation: "set", input: {}, expectedRevision: 123 })).rejects.toThrow("changed");
  }
  const doc = await owner.prepare(call, { config: "core.timezone", operation: "initialize", input: { value: "UTC" } });
  await expect(doc.commit({ ...call })).rejects.toThrow("another call");
  config.update({ timezone: "Europe/London" });
  await expect(doc.commit(call)).rejects.toThrow("changed");
  expect(config.snapshot().value.timezone).toBe("Europe/London");
  const trust = await owner.prepare(call, { config: "chat.trusted_directories", operation: "modify", input: { add: [preview] } });
  preview.path = join(preview.path, "moved");
  await expect(trust.commit(call)).rejects.toThrow("Folder access changed");
  const toggle = await owner.prepare(call, { config: "plugin.sample", operation: "enable", input: {} });
  plugin.configuration.visible = true;
  await expect(toggle.commit(call)).rejects.toThrow("changed during approval");
});

it("binds the original proposal and rejects unsupported effects before presenting a change", async () => {
  const { owner, call, config } = fixture();
  const key = "core.timezone", input = { value: "UTC" };
  await expect(owner.prepare(call, { config: key, operation: "set", input })).rejects.toThrow("reload-extensions");
  const plan = await owner.prepare(call, { config: key, operation: "initialize", input });
  input.value = "Europe/London";
  expect(plan.confirmation.details?.content).toContain('"UTC"');
  expect(Object.isFrozen(plan.confirmation.details)).toBe(true);
  await plan.commit(call);
  expect(config.snapshot().value.timezone).toBe("UTC");
});
