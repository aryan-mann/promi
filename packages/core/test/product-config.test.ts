import { DEFAULT_SUBAGENT_TYPES } from "../src/core/config/entries/subagents.js";
import { DEFAULT_VOICE_SETTINGS } from "@promi/protocol";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppPaths } from "@promi/config";
import { describe, expect, it, vi } from "vitest";

import { ProductConfigStore } from "../src/core/config/store.js";

function addRoute(config: ProductConfigStore, input: object): void {
  config.commitConfigMutation(config.prepareConfigMutation("core.credential_routes", "create", input));
}

describe("ProductConfigStore", () => {
  function setup(env: NodeJS.ProcessEnv = {}) {
    const home = mkdtempSync(join(tmpdir(), "prom-config-"));
    const paths = createAppPaths({ home, env: {} });
    return {
      paths,
      config: new ProductConfigStore(paths, {
        env,
        resolveGithubToken: () => undefined,
      }),
    };
  }

  it("moves retired instructions into Personalization once, preserving both texts", () => {
    const { paths, config } = setup();
    config.setPersonalization("---\nname: Example\n---\nExisting notes.");
    const old = JSON.parse(readFileSync(paths.configFile, "utf8"));
    const legacyKey = "core.shared_instructions";
    const text = "Lead with an answer.\n  Use metric units.";
    old.configs[legacyKey] = { schemaVersion: 1, revision: 3, value: { text } };
    writeFileSync(paths.configFile, JSON.stringify(old));
    try {
      config.reload();
      const merged = `---\nname: Example\n---\nExisting notes.\n\n## Standing preferences\n\n${text}`;
      expect(config.personalization()).toBe(merged);
      expect(config.snapshot().revisions["core.personalization"]).toBe(2);
      expect(config.snapshot().revisions[legacyKey]).toBeUndefined();
      expect(JSON.parse(readFileSync(paths.configFile, "utf8")).configs[legacyKey]).toBeUndefined();
      config.reload();
      expect(config.personalization()).toBe(merged);
      expect(config.snapshot().revisions["core.personalization"]).toBe(2);
    } finally { config.close(); }
  });

  it("creates a first-run config.json protected and without any credential value", () => {
    const { paths, config } = setup({ GH_TOKEN: "secret-value" });

    expect(config.snapshot()).toEqual({
      value: {
        sandbox: { enabled: true, passGithubToken: false },
        plugins: { overrides: {}, configurations: {} },
        models: { providerOverrides: {}, modelOverrides: {} },
        modelSelector: { enabled: false, pairs: [] },
        compaction: { model: "", thinking: "inherit" },
        dictation: { language: "en", vocabulary: [] },
        voice: { ...DEFAULT_VOICE_SETTINGS },
        subagents: DEFAULT_SUBAGENT_TYPES,
      },
      revisions: expect.any(Object),
      availability: { githubToken: true },
    });
    const persisted = readFileSync(paths.configFile, "utf8");
    expect(JSON.parse(persisted)).toEqual({
      version: 4,
      configs: {
        "core.compaction": {
          schemaVersion: 1,
          revision: 0,
          value: { model: "", thinking: "inherit" },
        },
        "core.credential_routes": {
          schemaVersion: 2,
          revision: 0,
          value: [],
        },
        "core.dictation": {
          schemaVersion: 1,
          revision: 0,
          value: { language: "en", vocabulary: [] },
        },
        "core.voice": { schemaVersion: 1, revision: 0, value: { ...DEFAULT_VOICE_SETTINGS } },
        "core.model_selector": { schemaVersion: 1, revision: 0, value: { enabled: false, pairs: [] } },
        "core.models": {
          schemaVersion: 1,
          revision: 0,
          value: { providerOverrides: {}, modelOverrides: {} },
        },
        "core.plugins": {
          schemaVersion: 1,
          revision: 0,
          value: { overrides: {}, configurations: {} },
        },
        "core.personalization": { schemaVersion: 1, revision: 0, value: { content: "" } },
        "core.private_credentials": { schemaVersion: 1, revision: 0, value: { references: {} } },
        "core.sandbox": {
          schemaVersion: 1,
          revision: 0,
          value: { enabled: true, passGithubToken: false },
        },
        "core.subagents": { schemaVersion: 2, revision: 0, value: DEFAULT_SUBAGENT_TYPES },
        "core.timezone": { schemaVersion: 1, revision: 0, value: {} },
      },
    });
    expect(persisted).not.toContain("secret-value");
  });

  it.each([true, false])("preserves saved sandbox %s even at revision zero across unrelated saves and reloads", (enabled) => {
    const { paths, config } = setup();
    // Old first-run defaults and deliberate choices are indistinguishable: preserve both.
    writeFileSync(paths.configFile, JSON.stringify({ version: 4, configs: {
      "core.sandbox": { schemaVersion: 1, revision: 0, value: { enabled, passGithubToken: false } },
    } }));
    config.reload();
    config.update({ timezone: "UTC" });
    config.reload();
    expect(config.snapshot().value.sandbox).toEqual({ enabled, passGithubToken: false });
    const reopened = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    expect(reopened.snapshot().value.sandbox).toEqual({ enabled, passGithubToken: false });
  });

  it("persists user-ranked pairs, retains stale entries and revision-checks confirmed changes", () => {
    const { paths, config } = setup();
    const pairs = [
      { model: "test/reasoner", thinking: "high" as const },
      { model: "test/reasoner", thinking: "low" as const },
      { model: "removed/plain", thinking: "off" as const },
    ];
    config.update({ modelSelector: { pairs } });
    config.update({ modelSelector: { enabled: true } });
    expect(new ProductConfigStore(paths, { env: {} }).snapshot().value.modelSelector).toEqual({ enabled: true, pairs });
    const clone = config.snapshot().value.modelSelector;
    clone.pairs.pop();
    expect(config.snapshot().value.modelSelector.pairs).toHaveLength(3);
    const prepared = config.prepareConfigMutation("core.model_selector", "set", { enabled: false }, 2);
    expect(prepared.confirmation?.message).toContain("Existing chat selections stay unchanged");
    config.update({ modelSelector: { pairs: [], expectedRevision: 2 } });
    expect(() => config.update({ modelSelector: { pairs, expectedRevision: 2 } })).toThrow(/another window/);
    expect(() => config.commitConfigMutation(prepared)).toThrow(/changed/);
    expect(() => config.update({ modelSelector: { pairs: [pairs[0]!, pairs[0]!] } })).toThrow(/unique/);
    expect(() => config.update({ modelSelector: { pairs: [{ model: "invalid", thinking: "off" }] } })).toThrow();
    const persisted = JSON.parse(readFileSync(paths.configFile, "utf8"));
    persisted.configs["core.model_selector"].value = { enabled: true, pairs: [{ model: "invalid", thinking: "fictional" }] };
    writeFileSync(paths.configFile, JSON.stringify(persisted));
    const restored = new ProductConfigStore(paths, { env: {} }).snapshot().value;
    expect(restored.modelSelector).toEqual({ enabled: false, pairs: [] });
    expect(restored.sandbox).toEqual(config.snapshot().value.sandbox);
  });

  it("keeps the protected sandbox default for existing, partial, or unreadable configuration", () => {
    const { paths } = setup();
    const load = () => new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    writeFileSync(paths.configFile, `${JSON.stringify({ version: 4, configs: {} })}\n`);
    expect(load().snapshot().value.sandbox).toEqual({ enabled: true, passGithubToken: false });
    writeFileSync(paths.configFile, "{ not json");
    expect(load().snapshot().value.sandbox).toEqual({ enabled: true, passGithubToken: false });
    expect(readFileSync(paths.configFile, "utf8")).toBe("{ not json");
    writeFileSync(paths.configFile, `${JSON.stringify({ version: 1, sandbox: { passGithubToken: false } })}\n`);
    expect(load().snapshot().value.sandbox).toEqual({ enabled: true, passGithubToken: false });
  });

  it("refuses configuration written by a newer Promi and leaves it unchanged", () => {
    const { paths } = setup();
    const newer = `${JSON.stringify({ version: 5, configs: { future: { schemaVersion: 1, revision: 3, value: true } } })}\n`;
    writeFileSync(paths.configFile, newer);
    expect(() => new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }))
      .toThrow(/written by a newer Promi \(format version 5; this Promi reads up to 4\)/);
    expect(readFileSync(paths.configFile, "utf8")).toBe(newer);
  });

  it("migrates only saved single-source credential routes without adding grants or exposing values", () => {
    const { paths } = setup();
    const id = "7f58a2a9-1fd7-47f7-a50b-4f3e05c883c8";
    writeFileSync(paths.configFile, `${JSON.stringify({
      version: 4,
      configs: {
        "core.credential_routes": {
          schemaVersion: 1,
          revision: 3,
          value: [{
            id,
            enabled: true,
            sourceEnv: "LEGACY_API_KEY",
            host: "api.example.test",
            pathPrefix: "/private/",
            injection: { kind: "header", name: "X-API-Key" },
          }],
        },
      },
    })}\n`);

    const config = new ProductConfigStore(paths, {
      env: { LEGACY_API_KEY: "secret" },
      resolveGithubToken: () => undefined,
    });

    const description = config.describeConfig("core.credential_routes");
    expect(description).toMatchObject({ schemaVersion: 2, revision: 3 });
    expect(description.value).toEqual([{
      id, enabled: true, host: "api.example.test", pathPrefix: "/private/",
      sourceEnvs: ["LEGACY_API_KEY"], exposeAs: [], injection: { kind: "header", name: "X-API-Key" },
      available: true, availableSourceEnv: "LEGACY_API_KEY",
    }]);
    expect(readFileSync(paths.configFile, "utf8")).not.toContain('"secret"');
  });

  it("preserves arbitrary saved routes, disabled state and aliases across reload", () => {
    const { paths, config } = setup();
    addRoute(config, {
      enabled: false, sourceEnvs: ["PRIVATE_TOKEN", "FALLBACK_TOKEN"], exposeAs: ["SDK_TOKEN"],
      host: "private.example.test", injection: { kind: "basic", username: "service" },
    });
    const saved = config.describeConfig("core.credential_routes");
    const before = readFileSync(paths.configFile, "utf8");
    const reloaded = new ProductConfigStore(paths, { env: {} });
    expect(reloaded.describeConfig("core.credential_routes")).toEqual(saved);
    expect(readFileSync(paths.configFile, "utf8")).toBe(before);
    expect(reloaded.credentialRoutesForSandbox()).toEqual([]);
  });

  it("initializes the user timezone once, validates overrides and preserves it across reload", () => {
    const { paths, config } = setup();
    expect(config.snapshot().value.timezone).toBeUndefined();
    config.update({ initializeTimezone: "Asia/Kolkata" });
    config.update({ initializeTimezone: "America/Los_Angeles" });
    expect(config.snapshot().value.timezone).toBe("Asia/Kolkata");
    config.update({ timezone: "Europe/London" });
    config.update({ initializeTimezone: "UTC" });
    expect(new ProductConfigStore(paths).snapshot().value.timezone).toBe("Europe/London");
    expect(() => config.update({ timezone: "Not/AZone" })).toThrow();
    expect(config.snapshot().value.timezone).toBe("Europe/London");
  });

  it("persists validated updates and publishes changes", () => {
    const { paths, config } = setup();
    const listener = vi.fn();
    config.subscribe(listener);

    config.update({ sandbox: { enabled: true, passGithubToken: true } });

    expect(listener).toHaveBeenCalledOnce();
    expect(new ProductConfigStore(paths, {
      env: {},
      resolveGithubToken: () => undefined,
    }).snapshot().value).toEqual({
      modelSelector: { enabled: false, pairs: [] },
      sandbox: { enabled: true, passGithubToken: true },
      plugins: { overrides: {}, configurations: {} },
      models: { providerOverrides: {}, modelOverrides: {} },
      compaction: { model: "", thinking: "inherit" },
      dictation: { language: "en", vocabulary: [] },
        voice: { ...DEFAULT_VOICE_SETTINGS },
      subagents: DEFAULT_SUBAGENT_TYPES,
    });
  });

  it("persists plugin configuration separately from activation overrides", () => {
    const { paths, config } = setup();

    config.setPluginConfiguration("pi-meta-chats", { interval: 7 });

    expect(
      new ProductConfigStore(paths, {
        env: {},
        resolveGithubToken: () => undefined,
      }).snapshot().value.plugins,
    ).toEqual({
      overrides: {},
      configurations: { "pi-meta-chats": { interval: 7 } },
    });
  });

  it("persists provider and model visibility without storing credentials", () => {
    const { paths, config } = setup();

    config.update({
      models: {
        providerOverrides: { openrouter: true },
        modelOverrides: { "openrouter/openai/gpt-5": false },
      },
    });

    expect(new ProductConfigStore(paths).snapshot().value.models).toEqual({
      providerOverrides: { openrouter: true },
      modelOverrides: { "openrouter/openai/gpt-5": false },
    });
    expect(readFileSync(paths.configFile, "utf8")).not.toContain("apiKey");
  });

  it("accepts only enabled compaction models and keeps the chat's model by default", () => {
    const { paths, config } = setup();
    expect(config.compactionModel()).toEqual({ model: "", thinking: "inherit" });
    expect(() => config.update({ compaction: { model: "openai/gpt-5-mini" } })).toThrow(
      "Model availability is not known yet",
    );

    const enabled = new Set(["openai/gpt-5-mini"]);
    config.setModelAvailability((provider, id) => enabled.has(`${provider}/${id}`));
    expect(() => config.update({ compaction: { model: "openai/disabled" } })).toThrow(
      "Model openai/disabled is unknown or disabled",
    );
    expect(() => config.update({ compaction: { model: "no-slash" } })).toThrow();
    expect(() => config.update({ compaction: { thinking: "maximum" as never } })).toThrow();
    expect(config.compactionModel()).toEqual({ model: "", thinking: "inherit" });

    config.update({ compaction: { model: "openai/gpt-5-mini", thinking: "low" } });
    // Changing only the effort keeps the model, even if it is later disabled.
    enabled.clear();
    config.update({ compaction: { thinking: "minimal" } });
    expect(new ProductConfigStore(paths).compactionModel()).toEqual({
      model: "openai/gpt-5-mini",
      thinking: "minimal",
    });
    config.update({ compaction: { model: "" } });
    expect(config.compactionModel()).toEqual({ model: "", thinking: "minimal" });
  });

  it("offers the compaction model to self_config with confirmation and validation", () => {
    const { config } = setup();
    config.setModelAvailability((provider, id) => `${provider}/${id}` === "anthropic/claude-haiku");

    expect(config.searchConfigs("compaction summary model")).toMatchObject([
      { key: "core.compaction", mutations: ["set"] },
    ]);
    expect(config.describeConfig("core.compaction")).toMatchObject({
      revision: 0,
      value: { model: "", thinking: "inherit" },
    });
    expect(() => config.prepareConfigMutation(
      "core.compaction", "set", { model: "anthropic/unknown" }, 0,
    )).toThrow("unknown or disabled");
    expect(() => config.prepareConfigMutation("core.compaction", "set", {}, 0)).toThrow();

    const prepared = config.prepareConfigMutation(
      "core.compaction", "set", { model: "anthropic/claude-haiku", thinking: "off" }, 0,
    );
    expect(prepared.confirmation).toMatchObject({
      title: "Change the compaction model?",
      message: expect.stringContaining("anthropic/claude-haiku (off effort)"),
    });
    expect(config.compactionModel().model).toBe("");
    config.commitConfigMutation(prepared);
    expect(config.compactionModel()).toEqual({ model: "anthropic/claude-haiku", thinking: "off" });
    expect(config.describeConfig("core.compaction").revision).toBe(1);
  });

  it("preserves unknown config entries while defaulting only invalid known entries", () => {
    const { paths } = setup();
    writeFileSync(paths.configFile, `${JSON.stringify({
      version: 4,
      configs: {
        "core.sandbox": {
          schemaVersion: 1,
          revision: 7,
          value: { enabled: "invalid", passGithubToken: true },
        },
        "core.models": {
          schemaVersion: 99,
          revision: 4,
          value: { futureField: true },
        },
        "future.plugin.setting": {
          schemaVersion: 3,
          revision: 2,
          value: { retained: true },
        },
      },
    })}\n`);

    const config = new ProductConfigStore(paths, {
      env: {},
      resolveGithubToken: () => undefined,
    });

    expect(config.snapshot().value.sandbox).toEqual({
      enabled: true,
      passGithubToken: false,
    });
    expect(config.snapshot().value.models).toEqual({
      providerOverrides: {},
      modelOverrides: {},
    });
    expect(JSON.parse(readFileSync(paths.configFile, "utf8"))).toMatchObject({
      configs: {
        "core.sandbox": { revision: 0 },
        "core.models": {
          schemaVersion: 99,
          revision: 4,
          value: { futureField: true },
        },
        "future.plugin.setting": {
          schemaVersion: 3,
          revision: 2,
          value: { retained: true },
        },
      },
    });
    expect(() => config.update({
      models: { modelOverrides: { "provider/model": false } },
    })).toThrow("newer schema version 99");
  });

  it("never overwrites an unreadable config.json until it is repaired or explicitly reset", () => {
    const { paths } = setup();
    const broken = '{\n  "version": 4\n  "configs": {}\n}\n';
    writeFileSync(paths.configFile, broken);
    const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });

    expect(config.snapshot().value).toEqual({
      modelSelector: { enabled: false, pairs: [] },
      sandbox: { enabled: true, passGithubToken: false },
      plugins: { overrides: {}, configurations: {} },
      models: { providerOverrides: {}, modelOverrides: {} },
      compaction: { model: "", thinking: "inherit" },
      dictation: { language: "en", vocabulary: [] },
        voice: { ...DEFAULT_VOICE_SETTINGS },
      subagents: DEFAULT_SUBAGENT_TYPES,
    });
    expect(config.unreadable()).toMatchObject({ file: "config", path: paths.configFile });
    expect(config.unreadable()?.message).toMatch(/line 3 column 3/);
    expect(() => config.update({ timezone: "Europe/London" })).toThrow(/config\.json could not be read/);
    config.reload();
    expect(readFileSync(paths.configFile, "utf8")).toBe(broken);

    // Repairing the file and reloading picks it up again.
    writeFileSync(paths.configFile, `${JSON.stringify({ version: 4, configs: {
      "core.timezone": { schemaVersion: 1, revision: 2, value: { value: "Asia/Tokyo" } },
    } })}\n`);
    config.reload();
    expect(config.unreadable()).toBeUndefined();
    expect(config.snapshot().value.timezone).toBe("Asia/Tokyo");

    // Resetting keeps the broken file beside the profile and starts from protected defaults.
    writeFileSync(paths.configFile, broken);
    config.reload();
    config.resetUnreadable(new Date("2026-10-13T12:00:00.000Z"));
    expect(config.unreadable()).toBeUndefined();
    expect(readFileSync(`${paths.configFile}.corrupt-2026-10-13T12-00-00-000Z`, "utf8")).toBe(broken);
    expect(JSON.parse(readFileSync(paths.configFile, "utf8")).configs["core.sandbox"].value)
      .toEqual({ enabled: true, passGithubToken: false });
    expect(config.update({ timezone: "Europe/London" }).value.timezone).toBe("Europe/London");
  });

  it("migrates the former keep-updated plugin settings to meta chats", () => {
    const { paths } = setup();
    writeFileSync(
      paths.configFile,
      `${JSON.stringify({
        version: 3,
        sandbox: { enabled: true, passGithubToken: false },
        plugins: {
          overrides: { "pi-keep-me-updated": false },
          configurations: { "pi-keep-me-updated": { interval: 7 } },
        },
        models: { providerOverrides: {}, modelOverrides: {} },
      })}\n`,
    );

    const migrated = new ProductConfigStore(paths, {
      env: {},
      resolveGithubToken: () => undefined,
    }).snapshot().value.plugins;

    expect(migrated).toEqual({
      overrides: { "pi-meta-chats": false },
      configurations: { "pi-meta-chats": { interval: 7 } },
    });
    expect(readFileSync(paths.configFile, "utf8")).not.toContain("pi-keep-me-updated");
  });

  it("imports an authenticated host gh token only after access is enabled", () => {
    const home = mkdtempSync(join(tmpdir(), "prom-config-"));
    const paths = createAppPaths({ home, env: {} });
    const resolveGithubToken = vi.fn(() => "host-gh-token");
    const config = new ProductConfigStore(paths, {
      env: {},
      resolveGithubToken,
    });

    expect(resolveGithubToken).not.toHaveBeenCalled();
    config.update({ sandbox: { passGithubToken: true } });

    expect(resolveGithubToken).toHaveBeenCalledOnce();
    expect(config.snapshot().availability.githubToken).toBe(true);
    expect(config.githubTokenForSandbox()).toBe("host-gh-token");
    expect(readFileSync(paths.configFile, "utf8")).not.toContain("host-gh-token");

    resolveGithubToken.mockReturnValue("refreshed-host-gh-token");
    config.update({ sandbox: { passGithubToken: true } });
    expect(resolveGithubToken).toHaveBeenCalledTimes(2);
    expect(config.githubTokenForSandbox()).toBe("refreshed-host-gh-token");
  });

  it("progressively describes and revision-checks registered configs", () => {
    const { config } = setup({ EXAMPLE_STAGING_API_KEY: "staging-secret" });

    expect(config.searchConfigs("credential proxy")).toMatchObject([
      { key: "core.credential_routes", mutations: ["create", "remove", "update"] },
    ]);
    const description = config.describeConfig("core.credential_routes");
    expect(description).toMatchObject({ revision: 0 });
    expect(description.value).toEqual([]);

    const prepared = config.prepareConfigMutation(
      "core.credential_routes",
      "create",
      {
        sourceEnvs: ["EXAMPLE_STAGING_API_KEY"],
        exposeAs: [],
        host: "staging.example.test",
        injection: { kind: "bearer" },
      },
      0,
    );
    config.commitConfigMutation(prepared);

    const updated = config.describeConfig("core.credential_routes");
    expect(updated.revision).toBe(1);
    expect(updated.value).toEqual(expect.arrayContaining([expect.objectContaining({
      sourceEnvs: ["EXAMPLE_STAGING_API_KEY"],
      exposeAs: [],
      host: "staging.example.test",
      available: true,
      availableSourceEnv: "EXAMPLE_STAGING_API_KEY",
    })]));
    expect(() => config.commitConfigMutation(prepared)).toThrow(
      "expected revision 0, current revision 1",
    );
  });

  it("preserves masked aliases when updating another route field", () => {
    const { config } = setup({ EXAMPLE_API_KEY: "example-secret" });
    addRoute(config, {
      sourceEnvs: ["EXAMPLE_API_KEY"], exposeAs: ["SDK_API_KEY"],
      host: "api.example.test", injection: { kind: "basic", username: "api" },
    });
    const route = config.credentialRoutesForSandbox()[0];
    if (!route) throw new Error("Missing explicitly granted route");

    const prepared = config.prepareConfigMutation("core.credential_routes", "update", {
      id: route.id,
      changes: { host: "updated.example.test" },
    });
    config.commitConfigMutation(prepared);

    const updated = config.describeConfig("core.credential_routes").value as Array<{
      id: string;
      exposeAs: string[];
      host: string;
    }>;
    expect(updated.find((candidate) => candidate.id === route.id)).toMatchObject({
      exposeAs: ["SDK_API_KEY"],
      host: "updated.example.test",
    });
  });

  it("uses the first available credential source and rejects ambiguous aliases", () => {
    const { config } = setup({ FALLBACK_API_KEY: "fallback-secret", OTHER_API_KEY: "other-secret" });
    expect(config.credentialRoutesForSandbox()).toEqual([]);
    for (const host of ["api.example.test", "alternate.example.test"]) addRoute(config, {
      sourceEnvs: ["EXAMPLE_API_KEY", "FALLBACK_API_KEY"], exposeAs: ["SDK_API_KEY", "FALLBACK_API_KEY"],
      host, injection: { kind: "bearer" },
    });
    expect(config.credentialRoutesForSandbox()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        host: "api.example.test",
        sourceEnvs: ["EXAMPLE_API_KEY", "FALLBACK_API_KEY"],
        exposeAs: ["SDK_API_KEY", "FALLBACK_API_KEY"],
        value: "fallback-secret",
      }),
      expect.objectContaining({
        host: "alternate.example.test",
        value: "fallback-secret",
      }),
    ]));

    const second = config.prepareConfigMutation("core.credential_routes", "create", {
      sourceEnvs: ["OTHER_API_KEY"],
      exposeAs: ["SDK_API_KEY"],
      host: "other.example.test",
      injection: { kind: "bearer" },
    });
    config.commitConfigMutation(second);
    expect(() => config.credentialRoutesForSandbox()).toThrow(
      "Credential environment alias SDK_API_KEY maps to multiple values",
    );
  });

  it("rejects path-scoped or non-credential environment aliases", () => {
    const { config } = setup({ API_KEY: "secret" });
    expect(() => config.prepareConfigMutation("core.credential_routes", "create", {
      sourceEnvs: ["API_KEY"],
      exposeAs: ["MODEL_NAME"],
      host: "api.example.test",
      injection: { kind: "bearer" },
    })).toThrow("credential-like name");
    expect(() => config.prepareConfigMutation("core.credential_routes", "create", {
      sourceEnvs: ["API_KEY"],
      exposeAs: ["API_KEY"],
      host: "api.example.test",
      pathPrefix: "/v1/",
      injection: { kind: "bearer" },
    })).toThrow("cannot be combined with a path-scoped route");
  });

  it("rejects broad or non-HTTPS credential destinations", () => {
    const { config } = setup({ API_KEY: "secret" });

    expect(() => config.prepareConfigMutation(
      "core.credential_routes",
      "create",
      {
        sourceEnvs: ["API_KEY"],
        exposeAs: [],
        host: "*.example.test",
        injection: { kind: "bearer" },
      },
    )).toThrow("exact DNS hostname");
    expect(() => config.prepareConfigMutation(
      "core.credential_routes",
      "create",
      {
        sourceEnvs: ["API_KEY"],
        exposeAs: [],
        host: "http://api.example.test",
        injection: { kind: "bearer" },
      },
    )).toThrow("exact DNS hostname");
  });

  it("persists credential references but never their exact values", () => {
    const { paths, config } = setup({ TEST_STAGING_API_KEY: "  staging-secret  " });
    const prepared = config.prepareConfigMutation(
      "core.credential_routes",
      "create",
      {
        sourceEnvs: ["TEST_STAGING_API_KEY"],
        exposeAs: [],
        host: "staging.example.test",
        pathPrefix: "/api/",
        injection: { kind: "header", name: "X-API-Key" },
      },
    );
    config.commitConfigMutation(prepared);

    const persisted = readFileSync(paths.configFile, "utf8");
    expect(persisted).toContain("TEST_STAGING_API_KEY");
    expect(persisted).not.toContain("staging-secret");
    expect(config.credentialRoutesForSandbox()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        value: "  staging-secret  ",
        host: "staging.example.test",
      }),
    ]));
  });

  it("reloads config.json and credential discovery without restarting", () => {
    const { paths, config } = setup();
    writeFileSync(
      paths.configFile,
      `${JSON.stringify({
        version: 1,
        sandbox: { passGithubToken: true },
      })}\n`,
    );

    const reloaded = config.reload();

    expect(reloaded.value.sandbox).toEqual({
      enabled: true,
      passGithubToken: true,
    });
  });
});
