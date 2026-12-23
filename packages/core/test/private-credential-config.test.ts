import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createAppPaths } from "@promi/config";
import { afterEach, describe, expect, it } from "vitest";

import { ProductConfigStore } from "../src/core/config/store.js";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

function setup() {
  const home = mkdtempSync(join(tmpdir(), "promi-private-selection-"));
  homes.push(home);
  const paths = createAppPaths({ home, env: {} });
  const open = () => new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  return { paths, open, config: open() };
}

/** Selection persistence units, not runtime authentication/integration evidence. */
describe("private credential selection persistence", () => {
  it("persists only references, without creating a Vault, moving legacy credentials or granting use", () => {
    const { config, paths, open } = setup();
    mkdirSync(dirname(paths.authFile), { recursive: true });
    const legacy = JSON.stringify({ fixture: { type: "api_key", key: "scratch-legacy-value" } });
    writeFileSync(paths.authFile, legacy);
    expect(config.privateCredentialSelections()).toEqual({ revision: 0, references: {} });
    config.setPrivateCredentialSelection("model:mistral", "{{mistral.api_key}}", 0);
    config.setPrivateCredentialSelection("mcp:fixture:authorization", "{{service.token}}", 1);
    expect(open().privateCredentialSelections()).toEqual({ revision: 2, references: {
      "model:mistral": "{{mistral.api_key}}", "mcp:fixture:authorization": "{{service.token}}",
    } });
    expect(readFileSync(paths.authFile, "utf8")).toBe(legacy);
    expect(existsSync(paths.vaultFile)).toBe(false);
    expect(readFileSync(paths.configFile, "utf8")).not.toContain("scratch-legacy-value");
    config.close();
  });

  it("fences stale selections even after reference ABA and returns detached metadata", () => {
    const { config } = setup();
    config.setPrivateCredentialSelection("model:mistral", "{{first.key}}", 0);
    const first = config.privateCredentialSelections();
    first.references["model:mistral"] = "{{mutated.copy}}";
    expect(config.privateCredentialSelections().references["model:mistral"]).toBe("{{first.key}}");
    config.setPrivateCredentialSelection("model:mistral", "{{second.key}}", 1);
    config.setPrivateCredentialSelection("model:mistral", "{{first.key}}", 2);
    expect(() => config.setPrivateCredentialSelection("model:mistral", undefined, 1)).toThrow(/changed/);
    expect(config.privateCredentialSelections()).toEqual({ revision: 3, references: { "model:mistral": "{{first.key}}" } });
    config.setPrivateCredentialSelection("mcp:other", "{{other.key}}", 3);
    config.setPrivateCredentialSelection("model:mistral", undefined, 4);
    expect(config.privateCredentialSelections()).toEqual({ revision: 5, references: { "mcp:other": "{{other.key}}" } });
  });

  it("rejects literal values/invalid slots with fixed errors and exposes no generic mutation", () => {
    const { config } = setup();
    for (const [slot, reference] of [["model:mistral", "scratch-not-a-reference"], ["model:constructor", "{{key.name}}"], ["arbitrary", "{{key.name}}"]]) {
      expect(() => config.setPrivateCredentialSelection(slot!, reference, 0)).toThrow("Invalid private credential selection.");
    }
    expect(() => config.setPrivateCredentialSelection("model:mistral", "{{key.name}}", Number.NaN)).toThrow("Invalid private credential selection.");
    for (const operation of ["set", "create", "update", "remove"]) {
      expect(() => config.prepareConfigMutation("core.private_credentials", operation, {})).toThrow();
    }
    expect(config.searchConfigs("private credential")).not.toContainEqual(expect.objectContaining({ key: "core.private_credentials" }));
    expect(config.privateCredentialSelections()).toEqual({ revision: 0, references: {} });
  });

  it("never converts malformed selection configuration to an unbound legacy mode", () => {
    const { config, paths, open } = setup();
    config.setPrivateCredentialSelection("model:mistral", "{{key.name}}", 0);
    const document = JSON.parse(readFileSync(paths.configFile, "utf8"));
    document.configs["core.private_credentials"].value.references["model:mistral"] = "invalid-reference";
    const damaged = `${JSON.stringify(document, null, 2)}\n`;
    writeFileSync(paths.configFile, damaged);
    const reopened = open();
    expect(reopened.unreadable()).toBeDefined();
    expect(() => reopened.privateCredentialSelections()).toThrow(/unavailable/);
    expect(() => reopened.setPrivateCredentialSelection("model:mistral", undefined, 0)).toThrow(/unavailable/);
    expect(readFileSync(paths.configFile, "utf8")).toBe(damaged);
    config.reload();
    expect(() => config.privateCredentialSelections()).toThrow(/unavailable/);
    expect(readFileSync(paths.configFile, "utf8")).toBe(damaged);
  });

  it("refuses newer selection schemas instead of treating them as empty", () => {
    const { config, paths, open } = setup();
    config.setPrivateCredentialSelection("model:mistral", "{{key.name}}", 0);
    const document = JSON.parse(readFileSync(paths.configFile, "utf8"));
    document.configs["core.private_credentials"].schemaVersion = 2;
    const newer = `${JSON.stringify(document, null, 2)}\n`;
    writeFileSync(paths.configFile, newer);
    const reopened = open();
    expect(() => reopened.privateCredentialSelections()).toThrow(/newer schema/);
    expect(() => reopened.setPrivateCredentialSelection("model:mistral", undefined, 1)).toThrow(/newer schema/);
    expect(readFileSync(paths.configFile, "utf8")).toBe(newer);
  });

  it("does not publish a changed selection when durable writing fails", () => {
    const { config, paths } = setup();
    config.setPrivateCredentialSelection("model:mistral", "{{first.key}}", 0);
    const before = config.privateCredentialSelections();
    rmSync(paths.configFile);
    mkdirSync(paths.configFile);
    expect(() => config.setPrivateCredentialSelection("model:mistral", "{{second.key}}", 1)).toThrow();
    expect(config.privateCredentialSelections()).toEqual(before);
  });
});
