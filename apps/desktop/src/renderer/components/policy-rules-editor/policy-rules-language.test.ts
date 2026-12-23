import { CompletionContext } from "@codemirror/autocomplete";
import { json } from "@codemirror/lang-json";
import { EditorState } from "@codemirror/state";
import { BUILT_IN_TOOL_POLICIES, STARTER_TOOL_POLICIES, toolPolicyRulesSchema } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  formatPolicyRules,
  policyRulesCompletions,
  policyRulesDiagnostics,
  policyRulesHoverText,
} from "./policy-rules-language.js";

function state(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [json()] });
}

function messagesAt(doc: string): Array<{ text: string; message: string; severity: string }> {
  const editor = state(doc);
  return policyRulesDiagnostics(editor).map((diagnostic) => ({
    text: editor.doc.sliceString(diagnostic.from, diagnostic.to),
    message: diagnostic.message,
    severity: diagnostic.severity,
  }));
}

/** Completion labels with the cursor at the `|` marker. */
function complete(marked: string, explicit = true): string[] {
  const pos = marked.indexOf("|");
  const editor = state(marked.replace("|", ""));
  const result = policyRulesCompletions(new CompletionContext(editor, pos, explicit));
  return result ? result.options.map((option) => option.displayLabel ?? option.label) : [];
}

const decisionRules = STARTER_TOOL_POLICIES[0]!.policy.rules;

describe("policy rules formatting", () => {
  it("round-trips shipped policies and keeps short values on one line", () => {
    for (const rules of [decisionRules, ...BUILT_IN_TOOL_POLICIES.map((policy) => policy.rules)]) {
      const text = formatPolicyRules(rules);
      expect(JSON.parse(text)).toEqual(rules);
      expect(policyRulesDiagnostics(state(text))).toEqual([]);
    }
    const text = formatPolicyRules(decisionRules);
    expect(text).toContain('"tools": ["bash"]');
    expect(text).toContain('{ "var": "command" }');
    expect(text.startsWith("[\n  {\n")).toBe(true);
  });
});

describe("policy rules validation", () => {
  it("reports invalid JSON where it breaks", () => {
    const [problem] = messagesAt('[{"id": "a",}]');
    expect(problem?.message).toMatch(/^This isn't valid JSON/);
    expect(problem?.severity).toBe("error");
  });

  it("requires a list of rules", () => {
    expect(messagesAt('{"id": "a"}')).toEqual([
      { text: '{"id": "a"}', message: "Rules are a JSON list: [ … ].", severity: "error" },
    ]);
  });

  it("marks wrong values, unknown fields and missing fields from the protocol schemas", () => {
    const doc = formatPolicyRules([
      { id: "a", tools: ["bash"], effect: "maybe", when: true },
      { id: "b", tool: ["bash"], judge: { text: "Posting comments" } },
      { id: "c", tools: ["bash"], effect: "deny" },
    ]);
    expect(messagesAt(doc)).toEqual([
      { text: '"maybe"', message: "Must be one of: allow, ask, deny.", severity: "error" },
      { text: "{", message: 'Missing "tools".', severity: "error" },
      { text: '"tool"', message: "\"tool\" isn't a rule field.", severity: "error" },
      { text: "{", message: 'Missing "when".', severity: "error" },
    ]);
  });

  it("shows condition errors from the shared expression checks", () => {
    const [problem] = messagesAt(formatPolicyRules([{ id: "a", tools: ["bash"], effect: "deny", when: { log: 1 } }]));
    expect(problem?.text).toBe('{ "log": 1 }');
    const parsed = toolPolicyRulesSchema.safeParse([{ id: "a", tools: ["bash"], effect: "deny", when: { log: 1 } }]);
    expect(parsed.success).toBe(false);
    expect(problem?.message).toBe(parsed.error?.issues[0]?.message);
  });

  it("marks duplicate rule IDs and warns about judging every tool", () => {
    const duplicate = formatPolicyRules([
      { id: "same", tools: ["bash"], effect: "deny", when: true },
      { id: "same", tools: ["*"], judge: { text: "Anything risky" } },
    ]);
    expect(messagesAt(duplicate)).toEqual([
      { text: '"same"', message: "Rule IDs must be unique within a policy", severity: "error" },
      { text: '"same"', message: "Rule IDs must be unique within a policy", severity: "error" },
      { text: '["*"]', message: expect.stringContaining("every tool call"), severity: "warning" },
    ]);
  });
});

describe("policy rules completion", () => {
  it("suggests rule templates in the list and fields a rule doesn't have yet", () => {
    expect(complete("[|]")).toEqual(["Condition rule", "Judge rule"]);
    expect(complete('[{ "id": "a", | }]')).toEqual(expect.arrayContaining(["tools", "effect", "when", "judge", "description"]));
    expect(complete('[{ "id": "a", | }]')).not.toContain("id");
    // A judge rule no longer offers condition-rule fields.
    expect(complete('[{ "judge": { "text": "x" }, | }]')).not.toContain("effect");
    expect(complete('[{ "id": "a", "judge": { | } }]')).toEqual(["text", "alwaysConfirm"]);
  });

  it("suggests allowed values, tools, operators and variables", () => {
    expect(complete('[{ "effect": "|" }]')).toEqual(['"allow"', '"ask"', '"deny"']);
    expect(complete('[{ "judge": { "alwaysConfirm": | } }]')).toEqual(["true", "false"]);
    expect(complete('[{ "tools": [|] }]')).toContain('"bash"');
    expect(complete('[{ "when": { | } }]')).toEqual(expect.arrayContaining(["regex", "or", "var", "==="]));
    expect(complete('[{ "when": { "var": | } }]')).toEqual(['"command"', '"tool"', '"args."']);
  });

  it("stays quiet mid-word unless asked", () => {
    expect(complete('[{ "id": "abc|" }]', false)).toEqual([]);
  });
});

describe("policy rules hover", () => {
  it("explains fields from the schema and condition operators", () => {
    const doc = formatPolicyRules([{ id: "a", tools: ["bash"], effect: "ask", when: { regex: [{ var: "command" }, "x"] } }]);
    const effect = policyRulesHoverText(state(doc), doc.indexOf('"effect"') + 2);
    expect(effect).toMatchObject({ title: "effect" });
    expect(effect?.text).toContain("One of: allow, ask, deny.");
    expect(policyRulesHoverText(state(doc), doc.indexOf('"regex"') + 2)?.text).toContain("Case-insensitive pattern match");
    expect(policyRulesHoverText(state(doc), doc.indexOf('"command"') + 2)).toBeUndefined();
  });
});
