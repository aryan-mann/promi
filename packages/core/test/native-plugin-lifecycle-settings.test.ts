import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createRegistry } from "@promi/runtime/native";
import { afterEach, expect, it } from "vitest";
import { AppStateService } from "../src/core/state/app-state.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { InterruptibleOperationBroker } from "../src/core/state/interruptible-operations.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { NativeModelSettings } from "../src/core/models/settings.js";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { NativeProductDomain, type NativeProductOptions } from "../src/core/system/product-tools/domain.js";
import { createNativeProfileDirectories } from "../src/core/prompts/profile.js";
import { NativeSkillCatalog } from "../src/core/prompts/skills.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { CredentialVault } from "../src/core/vault/store.js";

class ProductDomainFixture extends NativeProductDomain {
  constructor(options: NativeProductOptions) { super(options); }
  protected override async runHostTool(): Promise<never> { throw new Error("Unexpected tool execution"); }
  override async submitSessionMessage(): Promise<never> { throw new Error("Unexpected chat message"); }
  close() { return this.closeDomain(); }
}

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it.each(["succeeds", "fails"] as const)("advances the settings revision after lifecycle activation %s", async outcome => {
  const root = mkdtempSync(join(tmpdir(), "promi-lifecycle-settings-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  createNativeProfileDirectories(paths, requiredDirectories(paths));
  const source = join(root, "board");
  mkdirSync(join(source, "com.promi"), { recursive: true });
  writeFileSync(join(source, "com.promi/page.html"), "<!doctype html><title>Board</title>");
  writeFileSync(join(source, "com.promi/entry.mjs"), 'export default () => ({ name: "plugin.board" });');
  writeFileSync(join(source, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "board", description: "Canvas panel fixture",
    extensions: { "com.promi": { native: { contract: 1, entry: "./com.promi/entry.mjs" }, contributions: [{
      kind: "threadPanel", id: "board", title: "Board", file: "board.md", entry: "./com.promi/page.html",
      permissions: { capabilities: [], reason: "Display the board." },
    }] } },
  }));

  const store = SessionStore.load(paths.databaseFile);
  const toolPolicies = new ToolPolicyStore(paths.databaseFile);
  const interactions = new InteractionBroker();
  const operations = new InterruptibleOperationBroker();
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const vault = new CredentialVault({ path: paths.vaultFile });
  const models = new NativeModels(new NativeModelAuth(config, new PrivateCredentialSlots(config)));
  const modelSettings = new NativeModelSettings(models, config, { read: () => ({}), save: () => {} });
  const skills = new NativeSkillCatalog(paths.skillsDir);
  const trustedDirectories = new TrustedDirectories(paths, {});
  cleanup.push(() => store.close(), () => toolPolicies.close(), () => interactions.close(), () => operations.close(),
    () => config.close(), () => vault.close(), () => models.close(), () => modelSettings.close(), () => skills.close());

  let revisionDuringApply = 0;
  let rejectApply = outcome === "fails";
  const publicationError = new Error("Plugin resource publication failed");
  const plugins = new NativePluginManager(paths, config, {
    registry: createRegistry(), secure: tool => tool, consent: () => true,
    withIdleRebind: async publish => {
      if (!rejectApply) await publish();
      // Capture the revision after any notifications already emitted inside the apply.
      revisionDuringApply = appState.revisionSnapshot().settings;
      if (rejectApply) {
        rejectApply = false;
        throw publicationError;
      }
    },
  });
  const appState = new AppStateService(paths, store, interactions, operations, trustedDirectories, config,
    { summaries: () => ({}), subscribe: () => () => {} }, plugins);
  cleanup.push(() => plugins.close(), () => appState.close());
  const service = new ProductDomainFixture({
    paths, store, lifecycle: new LifecycleGate(), interactions, trustedDirectories, config, plugins,
    modelSettings, skills, toolPolicies, vault, appState, defaultUserInfo: "",
    automations: {
      isRunChat: () => false, runChatProvenance: () => undefined, get: () => undefined,
      create: () => { throw new Error("Unexpected automation"); },
      update: () => undefined, delete: () => false, runNow: () => undefined,
    },
  });
  cleanup.push(() => service.close());

  await service.runPluginLifecycle({ action: "prepare", source });
  expect(service.listPluginContributions().contributions).toEqual([]);
  const before = appState.revisionSnapshot().settings;
  const activation = service.runPluginLifecycle({ action: "activate", plugin: "board" });
  if (outcome === "succeeds") {
    await expect(activation).resolves.toMatchObject({
      title: "Board is on",
      message: "Ready to use. Open it from Canvas → +.",
    });
    expect(service.listPluginContributions().contributions).toMatchObject([
      { plugin: "board", id: "board", kind: "threadPanel" },
    ]);
  } else {
    await expect(activation).rejects.toBe(publicationError);
  }
  expect(revisionDuringApply).toBeGreaterThanOrEqual(before);
  expect(appState.revisionSnapshot().settings).toBeGreaterThan(revisionDuringApply);
});
