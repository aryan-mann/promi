import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  STARTER_TOOL_POLICIES,
  toolPolicyExpressionSchema,
  toolPolicyRuleSchema,
  toolPolicyStateSchema,
  type ToolPolicyRule,
} from "@promi/protocol";
import { evaluatePolicies, ToolPolicyStore, toolSelectorMatches, type ResolvedToolPolicy } from "../src/core/security/tool-policies.js";

const allow: ToolPolicyRule = {
  id: "sender", tools: ["send_email"], effect: "allow",
  when: { "===": [{ var: "args.from" }, "sender@example.com"] },
};
const policy = (rules: ToolPolicyRule[], name = "Mail"): ResolvedToolPolicy => ({ id: name.toLowerCase(), name, builtIn: false, rules });
const allowed = (policies: ResolvedToolPolicy[], tool: string, args: unknown, aliases: string[] = []) => {
  const result = evaluatePolicies(policies, tool, args, aliases);
  return !result.denies.length;
};

describe("tool policy decisions", () => {
  it("restricts matching tools by arguments, leaves unrelated tools alone, and gives deny precedence", () => {
    expect(allowed([policy([allow])], "send_email", { from: "sender@example.com" })).toBe(true);
    expect(allowed([policy([allow])], "send_email", { from: "elsewhere@example.com" })).toBe(false);
    expect(allowed([policy([allow])], "send_email", {})).toBe(false);
    expect(allowed([policy([allow])], "read", {})).toBe(true);
    const deny: ToolPolicyRule = { id: "stop", tools: ["*email"], effect: "deny", when: true };
    expect(evaluatePolicies([policy([allow, deny])], "send_email", { from: "sender@example.com" }).denies)
      .toEqual([expect.objectContaining({ ruleId: "stop", verdict: "deny" })]);
    expect(allowed([policy([{ ...deny, when: [] }])], "send_email", {})).toBe(true);
    expect(allowed([policy([allow, { ...allow, id: "fallback", when: true }])], "send_email", {})).toBe(true);
  });

  it("collects asks and the judge rules whose when matches, running judge rules without when", () => {
    const rules: ToolPolicyRule[] = [
      { id: "ask-all", tools: ["send_*"], effect: "ask", when: true },
      { id: "judge", tools: ["send_*"], judge: { text: "Sends secrets" } },
      { id: "judge-other", tools: ["send_*"], judge: { text: "Never" }, when: false },
    ];
    const result = evaluatePolicies([policy(rules)], "send_email", {});
    expect(result.denies).toEqual([]);
    expect(result.asks.map((outcome) => outcome.ruleId)).toEqual(["ask-all"]);
    expect(result.judge.map((target) => target.rule.id)).toEqual(["judge"]);
  });

  it("matches literal punctuation, wildcard selectors, and delegated aliases without changing arguments", () => {
    for (const [pattern, name, expected] of [
      ["*", "write", true], ["w?ite", "write", true], ["*a*b", "aaab", true],
      ["read", "read_file", false], ["a.b", "axb", false], ["*a*b", "aaa", false],
      ["read*", "read", true], ["?", "", false],
    ] as const) expect(toolSelectorMatches(pattern, name)).toBe(expected);
    const args = { path: "original.txt" };
    expect(allowed([policy([{ id: "files", tools: ["write"], effect: "deny", when: true }])], "promi_write", args, ["write"])).toBe(false);
    expect(args).toEqual({ path: "original.txt" });
  });

  it("matches regex patterns case-insensitively against the normalized Bash command, and not other tools", () => {
    const rule: ToolPolicyRule = { id: "prod", tools: ["*"], effect: "deny", when: { regex: [{ var: "command" }, "--context[= ]prod"] } };
    expect(evaluatePolicies([policy([rule])], "bash", { command: "kubectl \\\n  --CONTEXT   prod get pods" }).denies[0])
      .toMatchObject({ kind: "pattern", detail: "matched `--CONTEXT prod`" });
    expect(allowed([policy([rule])], "bash", { command: "kubectl --context dev get pods" })).toBe(true);
    expect(allowed([policy([rule])], "write", { command: "--context prod" })).toBe(true);
    const args: ToolPolicyRule = { id: "domain", tools: ["send_email"], effect: "deny", when: { "!": { regex: [{ var: "args.to" }, "@example\\.com$"] } } };
    expect(allowed([policy([args])], "send_email", { to: "a@EXAMPLE.com" })).toBe(true);
    expect(allowed([policy([args])], "send_email", { to: "a@other.test" })).toBe(false);
    expect(allowed([policy([args])], "send_email", { to: 42 })).toBe(false);
  });

  it("fails closed on evaluation errors and oversized or cyclic arguments", () => {
    const broken = { ...allow, when: { in: ["x", { var: "args.recipient" }] } };
    expect(allowed([policy([broken])], "send_email", { recipient: { indexOf: 1 } })).toBe(false);
    expect(allowed([policy([allow])], "send_email", { content: "x".repeat(1_000_001) })).toBe(false);
    const args: Record<string, unknown> = {};
    args.self = args;
    expect(allowed([policy([allow])], "send_email", args)).toBe(false);
  });
});

describe("bounded policy documents", () => {
  it("rejects unsupported operators, computed/prototype variables, invalid arity, and excessive nesting", () => {
    for (const expression of [undefined, { log: "leak" }, { map: [[], true] },
      { var: "args.__proto__.x" }, { var: "args.constructor" }, { var: "session" },
      { var: [{ cat: ["args", ".from"] }] }, { "===": [] }, { missing_some: ["one", ["args.x"]] },
      { "===": [1, 1], "!=": [2, 3] }, Array(1_001).fill(true),
      { regex: [{ var: "command" }] }, { regex: [{ var: "command" }, { var: "args.pattern" }] },
      { regex: [{ var: "command" }, "(unclosed"] }, { regex: [{ var: "command" }, "x".repeat(501)] },
    ]) expect(toolPolicyExpressionSchema.safeParse(expression).success).toBe(false);
    let nested: unknown = true;
    for (let i = 0; i < 25; i++) nested = { "!": nested };
    expect(toolPolicyExpressionSchema.safeParse(nested).success).toBe(false);
    expect(toolPolicyExpressionSchema.safeParse(Array.from({ length: 600 }, () => [true])).success).toBe(false);
    expect(toolPolicyExpressionSchema.safeParse({ and: [allow.when, { "!": { missing: ["args.from"] } }] }).success).toBe(true);
    expect(toolPolicyExpressionSchema.safeParse({ regex: [{ var: "command" }, "git\\s+push"] }).success).toBe(true);
  });

  it("accepts the three rule forms and nothing in between", () => {
    expect(toolPolicyRuleSchema.safeParse({ id: "a", tools: ["bash"], effect: "ask", when: true }).success).toBe(true);
    expect(toolPolicyRuleSchema.safeParse({ id: "a", tools: ["bash"], effect: "ask" }).success).toBe(false);
    expect(toolPolicyRuleSchema.safeParse({ id: "j", tools: ["*"], judge: { text: "x", alwaysConfirm: true } }).success).toBe(true);
    expect(toolPolicyRuleSchema.safeParse({ id: "x", tools: ["bash"], effect: "maybe" }).success).toBe(false);
    expect(toolPolicyRuleSchema.safeParse({ id: "x", tools: ["bash"], effect: "ask", judge: { text: "x" } }).success).toBe(false);
    expect(toolPolicyRuleSchema.safeParse({ id: "x", tools: ["bash"], judge: { text: "" } }).success).toBe(false);
  });

  it("requires unique names and IDs, active IDs that exist, and reserves promi: IDs", () => {
    const named = { id: "mail", name: "Mail", rules: [allow] };
    const state = (value: object) => toolPolicyStateSchema.safeParse({ revision: 0, activePolicyIds: [], judge: {}, seeded: [], policies: [named], ...value });
    expect(state({}).success).toBe(true);
    expect(state({ activePolicyIds: ["promi:bash-safety", "mail"] }).success).toBe(true);
    expect(state({ activePolicyIds: ["missing"] }).success).toBe(false);
    expect(state({ activePolicyIds: ["mail", "mail"] }).success).toBe(false);
    expect(state({ activePolicyIds: ["promi:unknown"] }).success).toBe(false);
    expect(state({ policies: [named, { ...named, id: "another", name: "MAIL" }] }).success).toBe(false);
    expect(state({ policies: [{ ...named, rules: [allow, allow] }] }).success).toBe(false);
    expect(state({ policies: [named, { ...named, name: "Different" }] }).success).toBe(false);
    expect(state({ policies: [{ ...named, id: "promi:mine" }] }).success).toBe(false);
    expect(state({ policies: [{ ...named, name: "Bash safety" }] }).success).toBe(false);
    const oversized = Array.from({ length: 40 }, (_, index) => ({ ...allow, id: `rule-${index}`, when: "x".repeat(8_000) }));
    expect(state({ policies: [{ ...named, rules: oversized }] }).success).toBe(false);
  });
});

describe("durable security policies", () => {
  const roots: string[] = [];
  const stores: ToolPolicyStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const database = () => {
    const root = mkdtempSync(join(tmpdir(), "promi-policy-test-"));
    roots.push(root);
    return join(root, "promi.sqlite");
  };
  const open = (file: string) => {
    const store = new ToolPolicyStore(file);
    stores.push(store);
    return store;
  };

  it("seeds Bash safety and Safety checks once, and a removal sticks", () => {
    const file = database();
    const first = open(file);
    expect(first.snapshot()).toMatchObject({
      activePolicyIds: ["promi:bash-safety", "decision-checks"],
      seeded: ["promi:bash-safety@1", "decision-checks@1"],
      policies: [STARTER_TOOL_POLICIES[0]!.policy],
    });
    const state = first.snapshot();
    first.replace({ ...state, activePolicyIds: [], policies: [] });
    expect(open(file).snapshot()).toMatchObject({ activePolicyIds: [], policies: [] });
  });

  it("renames a seeded starter, preserving edits, active IDs, chat overrides and idempotence", () => {
    const file = database(), first = open(file);
    const state = first.snapshot(), origin = "promi:jev-checks", id = "jev-checks-2";
    first.replace({ ...state, seeded: ["promi:bash-safety@1", "jev-checks@1"],
      policies: [{ id, name: "Customized checks", origin, rules: [allow] }], activePolicyIds: [id] });
    first.replaceChatOverrides({ chatId: "chat", revision: 0, policies: { [id]: false } });
    const migrated = open(file);
    const current = migrated.snapshot();
    expect(current).toMatchObject({ seeded: ["promi:bash-safety@1", "decision-checks@1"], activePolicyIds: ["decision-checks-2"],
      policies: [{ id: "decision-checks-2", name: "Customized checks", origin: "promi:decision-checks", rules: [allow] }] });
    expect(migrated.chatOverrides("chat").policies).toEqual({ "decision-checks-2": false });
    expect(open(file).snapshot()).toEqual(current);
  });

  it("leaves a conflicting user policy and old starter untouched", () => {
    const file = database(), first = open(file);
    const state = first.snapshot(), id = "jev-checks";
    const current = first.replace({ ...state, seeded: ["promi:bash-safety@1", "jev-checks@1"], activePolicyIds: [id, "decision-checks"],
      policies: [{ id, name: "Shipped checks", origin: "promi:jev-checks", rules: [allow] },
        { id: "decision-checks", name: "My checks", rules: [] }] });
    const reopened = open(file);
    expect(reopened.snapshot()).toEqual(current);
    expect(reopened.decisionChecksMigrationConflict).toBe(true);
  });

  it("does not reseed an old starter the user removed", () => {
    const file = database(), first = open(file);
    first.replace({ ...first.snapshot(), seeded: ["promi:bash-safety@1", "jev-checks@1"], activePolicyIds: [], policies: [] });
    expect(open(file).snapshot()).toMatchObject({ seeded: ["promi:bash-safety@1", "decision-checks@1"], activePolicyIds: [], policies: [] });
  });

  it("preserves an explicit saved judge selection across opens without replacing or defaulting it", () => {
    const file = database();
    const first = open(file);
    first.replace({ ...first.snapshot(), judge: { model: "private/old-classifier", threshold: 0.8 } });
    expect(open(file).snapshot().judge).toEqual({ model: "private/old-classifier", threshold: 0.8 });
  });

  it("persists policies and detects concurrent changes without mutating returned snapshots", () => {
    const file = database();
    const first = open(file);
    const second = open(file);
    const stale = second.snapshot();
    expect(() => first.assertAllowed("send_email", {})).not.toThrow();
    const saved = first.replace({ ...stale, activePolicyIds: ["mail"], policies: [{ id: "mail", name: "Mail", rules: [allow] }] });
    expect(second.snapshot()).toEqual(saved);
    expect(() => second.replace(stale)).toThrow("changed elsewhere");
    expect(() => second.assertAllowed("send_email", {})).toThrow("Denied by 'Mail': no allow rule matched these arguments.");
    saved.policies.length = 0;
    expect(first.snapshot().policies).toHaveLength(1);
    expect(() => open(file).assertAllowed("send_email", {})).toThrow("no allow rule matched");
    first.replace({ ...first.snapshot(), activePolicyIds: [] });
    expect(() => second.assertAllowed("send_email", {})).not.toThrow();
  });

  it("migrates the old default policy once and leaves the old row for older builds", () => {
    const file = database();
    writeFileSync(file, "", { mode: 0o600, flag: "wx" });
    const legacy = new DatabaseSync(file);
    legacy.exec("CREATE TABLE tool_policy_settings (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL, document TEXT NOT NULL)");
    const document = JSON.stringify({
      revision: 3, defaultPolicyId: "mail",
      policies: [{ id: "mail", name: "Mail", rules: [allow] }, { id: "decision-checks", name: "Safety checks", rules: [] }, { id: "bash", name: "Bash safety", rules: [] }],
    });
    legacy.prepare("INSERT INTO tool_policy_settings VALUES (1, 3, ?)").run(document);
    legacy.close();
    const state = open(file).snapshot();
    expect(state.activePolicyIds).toEqual(["promi:bash-safety", "mail", "decision-checks-2"]);
    expect(state.policies.map((entry) => [entry.id, entry.name])).toEqual([
      ["mail", "Mail"], ["decision-checks", "Safety checks"], ["bash", "Bash safety (yours)"], ["decision-checks-2", "Safety checks (Promi)"],
    ]);
    const check = new DatabaseSync(file);
    expect(check.prepare("SELECT document FROM tool_policy_settings WHERE id = 1").get()?.document).toBe(document);
    check.close();
  });

  it("applies, copies, and drops per-chat overrides", () => {
    const store = open(database());
    expect(store.effectivePolicies("chat-1").map((entry) => entry.id)).toEqual(["promi:bash-safety", "decision-checks"]);
    expect(() => store.assertAllowed("bash", { command: "rm -rf ~" }, [], "chat-1")).toThrow("Denied by 'Bash safety'");
    const saved = store.replaceChatOverrides({ chatId: "chat-1", revision: 0, policies: { "promi:bash-safety": false, gone: true } });
    expect(saved).toEqual({ chatId: "chat-1", revision: 1, policies: { "promi:bash-safety": false } });
    expect(() => store.replaceChatOverrides({ chatId: "chat-1", revision: 0, policies: {} })).toThrow("changed elsewhere");
    expect(() => store.assertAllowed("bash", { command: "rm -rf ~" }, [], "chat-1")).not.toThrow();
    expect(() => store.assertAllowed("bash", { command: "rm -rf ~" }, [], "chat-2")).toThrow();
    store.copyChatOverrides("chat-1", "fork");
    expect(store.chatOverrides("fork").policies).toEqual({ "promi:bash-safety": false });
    store.deleteChatOverrides("chat-1");
    expect(store.chatOverrides("chat-1")).toEqual({ chatId: "chat-1", revision: 0, policies: {} });
  });
});
