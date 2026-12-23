import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { validateManualInputArguments, validateManualInputSchema } from "../src/features/automations/input.js";
import { AutomationStore } from "../src/features/automations/store.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { SessionStore } from "../src/core/chats/session-store.js";

const manual = { kind: "manual" } as const;
const schema = {
  type: "object", properties: { githubUrl: { type: "string", format: "uri" } },
  required: ["githubUrl"], additionalProperties: false,
};

function definition(inputSchema = schema) {
  return { trigger: manual, inputSchema };
}

describe("manual automation input", () => {
  it("validates a bounded Draft 2020-12 object schema and an actual GitHub URL", () => {
    expect(() => validateManualInputSchema(schema, manual)).not.toThrow();
    expect(() => validateManualInputArguments(definition(), { githubUrl: "https://github.com/acme/project/pull/42" })).not.toThrow();
    expect(() => validateManualInputArguments(definition(), {})).toThrow(/required property 'githubUrl'/i);
    expect(() => validateManualInputArguments(definition(), { githubUrl: "not-a-url" })).toThrow(/format|uri/i);
    expect(() => validateManualInputArguments(definition(), { githubUrl: "https://github.com/a/b/pull/42", other: "x" })).toThrow(/additional properties/i);
    expect(() => validateManualInputArguments(definition(), undefined)).toThrow(/requires input arguments/i);
    expect(() => validateManualInputArguments({ trigger: manual, inputSchema: undefined }, { githubUrl: "https://github.com/a/b" })).toThrow(/does not accept/i);
  });

  it("rejects invalid, remote-referenced, regex, oversized and non-manual schemas", () => {
    expect(() => validateManualInputSchema({ type: "object", required: "missing" }, manual)).toThrow(/invalid input schema/i);
    expect(() => validateManualInputSchema({ type: "string" }, manual)).toThrow(/type.*object/i);
    expect(() => validateManualInputSchema(schema, { kind: "schedule", cron: "0 8 * * *", timezone: "UTC" })).toThrow(/only for manual/i);
    expect(() => validateManualInputSchema({ type: "object", $ref: "https://example.test/schema" }, manual)).toThrow(/\$ref/);
    expect(() => validateManualInputSchema({ type: "object", properties: { x: { type: "string", pattern: "(a+)+" } } }, manual)).toThrow(/pattern/);
    expect(() => validateManualInputSchema({ type: "object", description: "x".repeat(17_000) }, manual)).toThrow(/16000/);
    expect(() => validateManualInputArguments(definition(), { githubUrl: "https://github.com/", other: "x".repeat(17_000) })).toThrow(/16000/);
  });

  it("rejects bad or missing arguments before admitting a run and preserves a validated payload", async () => {
    const root = mkdtempSync(join(tmpdir(), "promi-manual-schema-domain-"));
    const file = join(root, "promi.sqlite");
    SessionStore.load(file).close();
    const executions: unknown[] = [];
    const manager = new AutomationManager(new AutomationStore(file), {
      async execute(execution) { executions.push(execution.inputArguments); },
    });
    try {
      manager.start();
      expect(() => manager.create({ name: "Bad schema", enabled: true, trigger: manual, prompt: "Review", runVisibility: "hidden", inputSchema: { type: "object", required: "oops" }, model: { provider: "p", id: "m" }, thinkingLevel: "off" })).toThrow(/invalid input schema/i);
      expect(manager.snapshot().automations).toEqual([]);
      const automation = manager.create({ name: "Review PR", enabled: true, trigger: manual, prompt: "Review", runVisibility: "hidden", inputSchema: schema, model: { provider: "p", id: "m" }, thinkingLevel: "off" });
      expect(() => manager.runNow(automation.id, automation.revision)).toThrow(/requires input arguments/i);
      expect(() => manager.runNow(automation.id, automation.revision, { githubUrl: "bad" })).toThrow(/format/i);
      expect(manager.history(automation.id)).toEqual([]);
      expect(executions).toEqual([]);
      const inputArguments = { githubUrl: "https://github.com/acme/project/pull/42" };
      const run = manager.runNow(automation.id, automation.revision, inputArguments);
      expect(run?.triggerKind).toBe("manual");
      await Promise.resolve();
      expect(executions).toEqual([inputArguments]);
      expect(() => manager.runNow(automation.id, automation.revision + 1, inputArguments)).toThrow(/changed/i);
    } finally {
      await manager.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
