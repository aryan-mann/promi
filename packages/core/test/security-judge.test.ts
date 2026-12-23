import type { ClassifierResult } from "@earendil-works/pi-ai";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/models";
import {
  BUILT_IN_TOOL_POLICIES,
  DEFAULT_JUDGE_SETTINGS,
  effectiveJudgeSettings,
  judgeOverridesSchema,
  judgeSettingsSchema,
  STARTER_TOOL_POLICIES,
  toolPolicyDecisionSchema,
  type JudgeSettings,
} from "@promi/protocol";
import { describe, expect, it, vi } from "vitest";

import { decideToolCall } from "../src/core/security/security.js";
import { createNativeSecurityJudge } from "../src/core/security/judge-binding.js";
import type { SecurityJudge } from "../src/core/security/judge.js";
import type { ResolvedToolPolicy } from "../src/core/security/tool-policies.js";

const settings: JudgeSettings = { ...DEFAULT_JUDGE_SETTINGS, model: "example/selected-classifier" };
const call = (command = "npm publish") => ({ tool: "bash", args: { command }, cwd: "/work", userMessages: [] });
const starter = STARTER_TOOL_POLICIES[0];
if (!starter) throw new Error("Missing starter policy");
const policies: ResolvedToolPolicy[] = [
  ...BUILT_IN_TOOL_POLICIES.map((policy) => ({ ...policy, builtIn: true })),
  { ...starter.policy, builtIn: false },
];

function result(choice: "allow" | "ask" | "block"): ClassifierResult {
  return {
    api: "test", provider: "example", model: "selected-classifier", stopReason: "stop",
    timestamp: 0,
    answers: {
      rule_1: { type: "choice", choice, confidence: 1, probabilities: { [choice]: 1 } },
      rule_2: { type: "choice", choice, confidence: 1, probabilities: { [choice]: 1 } },
    },
  };
}

describe("explicit classifier judge configuration", () => {
  it("has no vendor default, accepts empty consistently, and preserves an arbitrary saved selection", () => {
    expect(effectiveJudgeSettings({}).model).toBe("");
    expect(judgeSettingsSchema.parse(DEFAULT_JUDGE_SETTINGS).model).toBe("");
    expect(judgeOverridesSchema.parse({ model: "" })).toEqual({ model: "" });
    expect(effectiveJudgeSettings({ model: "private/classifier-v2" }).model).toBe("private/classifier-v2");
    expect(judgeSettingsSchema.safeParse({ ...settings, model: "chat-only" }).success).toBe(false);
  });

  it("does not call or suggest a model when unset, even if a judge is supplied", async () => {
    const classify = vi.fn<SecurityJudge["classify"]>(async () => result("block"));
    const decision = await decideToolCall(policies, call(), { judge: { classify }, judgeSettings: DEFAULT_JUDGE_SETTINGS });
    expect(classify).not.toHaveBeenCalled();
    expect(toolPolicyDecisionSchema.parse(decision)).toMatchObject({ verdict: "ask", judgeSkipped: true });
    expect(decision.judgeMs).toBeUndefined();
    expect(decision.outcomes.every((outcome) => outcome.skipped && outcome.error === "judge model unset")).toBe(true);
    expect(decision.reason).toContain("human confirmation required");
  });

  it("uses the configured chat model only when the classifier is unavailable, with the same redacted inputs", async () => {
    const classify = vi.fn<SecurityJudge["classify"]>(async () => result("allow"));
    const complete = vi.fn<NonNullable<SecurityJudge["complete"]>>(async () => result("block"));
    const fallbackModel = "enabled/chat";
    const judge = { classify, complete, available: () => true, fallbackAvailable: (model: string) => model === fallbackModel };
    const judgeSettings = { ...settings, fallbackModel };
    const observation = { ...call(), userMessages: ["omitted earlier", "second", "third", "Authorization: token12345"] };
    await expect(decideToolCall(policies, observation, { judge, judgeSettings })).resolves.toMatchObject({ verdict: "allow" });
    expect(complete).not.toHaveBeenCalled();
    await expect(decideToolCall(policies, observation, { judge: { ...judge, available: () => false }, judgeSettings })).resolves.toMatchObject({ verdict: "deny" });
    const request = complete.mock.calls[0];
    expect(request?.[0]).toBe(fallbackModel);
    expect(request?.[1]).toEqual(classify.mock.calls[0]?.[1]);
    expect(JSON.stringify(request?.[1])).not.toMatch(/omitted earlier|token12345/);
    await expect(decideToolCall(policies, observation, { judge: { ...judge, available: () => false, fallbackAvailable: () => false }, judgeSettings })).resolves.toMatchObject({ verdict: "ask" });
  });

  it("reserves fallback time even when the primary provider ignores cancellation", async () => {
    const classify = vi.fn<SecurityJudge["classify"]>(() => new Promise(() => {}));
    const complete = vi.fn<NonNullable<SecurityJudge["complete"]>>(async (_model, _context, signal) => {
      expect(signal.aborted).toBe(false);
      return result("block");
    });
    const decision = await decideToolCall(policies, call(), {
      judge: { classify, complete, fallbackAvailable: () => true },
      judgeSettings: { ...settings, fallbackModel: "enabled/chat", timeoutMs: 250 },
    });
    expect(classify.mock.calls[0]?.[2].aborted).toBe(true);
    expect(complete).toHaveBeenCalledOnce();
    expect(decision.verdict).toBe("deny");
  });

  it("does not start the fallback when the caller cancels during classification", async () => {
    const controller = new AbortController();
    const classify = vi.fn<SecurityJudge["classify"]>(() => {
      controller.abort(new Error("caller stopped"));
      return new Promise(() => {});
    });
    const complete = vi.fn<NonNullable<SecurityJudge["complete"]>>(async () => result("allow"));
    await expect(decideToolCall(policies, call(), {
      judge: { classify, complete, fallbackAvailable: () => true },
      judgeSettings: { ...settings, fallbackModel: "enabled/chat", timeoutMs: 250 },
      signal: controller.signal,
    })).rejects.toThrow("caller stopped");
    expect(complete).not.toHaveBeenCalled();
  });

  it("accepts only a structured answer from the selected ordinary model", async () => {
    const faux = fauxProvider({ tokensPerSecond: Infinity });
    const model = faux.getModel();
    const models = createModels();
    models.setProvider(faux.provider);
    const judge = createNativeSecurityJudge(models, { allowed: () => false, configured: () => true,
      chatAllowed: (id, name) => id === model.provider && name === model.id });
    const judgeSettings = { ...settings, model: "", fallbackModel: `${model.provider}/${model.id}` };
    faux.setResponses([input => {
      expect(input.messages.flatMap(item => item.role === "system" ? item.toolsAdded ?? [] : []).map(tool => tool.name)).toEqual(["judge_answer"]);
      expect(input.messages.map(message => message.role)).toEqual(["system", "user"]);
      return fauxAssistantMessage(fauxToolCall("judge_answer", {
        rule_1: { choice: "block", probability: 1 }, rule_2: { choice: "allow", probability: 1 },
      }),
        { stopReason: "toolUse" });
    }]);
    const decision = await decideToolCall(policies, call(), { judge, judgeSettings });
    expect(decision, JSON.stringify(decision.outcomes)).toMatchObject({ verdict: "deny" });
    faux.setResponses([fauxAssistantMessage("Allow this in plain text.")]);
    await expect(decideToolCall(policies, call(), { judge, judgeSettings })).resolves.toMatchObject({ verdict: "ask" });
  });

  it.each([
    ["unavailable", "example/selected-classifier isn't an available classifier"],
    ["unauthed", "example has no usable credentials"],
    ["disallowed", "example isn't allowed for the judge"],
  ])("requires confirmation for %s judge rules without inference or replacing the selection", async (_state, reason) => {
    const classify = vi.fn<SecurityJudge["classify"]>(async () => result("block"));
    const decision = await decideToolCall(policies, call(), {
      judge: { classify, inactiveReason: () => reason, available: () => false }, judgeSettings: settings,
    });
    expect(classify).not.toHaveBeenCalled();
    expect(decision).toMatchObject({ verdict: "ask", judgeSkipped: true });
    expect(decision.outcomes).toHaveLength(2);
    expect(decision.outcomes.every((outcome) => outcome.skipped && outcome.detail === `not checked: ${reason}; human confirmation required`)).toBe(true);
    expect(settings.model).toBe("example/selected-classifier");
  });

  it.each(["allow", "ask", "block"] as const)("uses exactly the selected usable classifier for %s", async (choice) => {
    const classify = vi.fn<SecurityJudge["classify"]>(async () => result(choice));
    const decision = await decideToolCall(policies, call(), {
      judge: { classify, available: () => true }, judgeSettings: settings,
    });
    expect(classify).toHaveBeenCalledOnce();
    expect(classify.mock.calls[0]?.[0]).toBe("example/selected-classifier");
    expect(decision.verdict).toBe(choice === "block" ? "deny" : choice);
    expect(decision.judgeSkipped).toBeUndefined();
    expect(decision.outcomes.every((outcome) => !outcome.skipped)).toBe(true);
  });

  it("keeps deterministic denies, allow lists, and asks authoritative when judge rules are inactive", async () => {
    const judge: SecurityJudge = { available: () => false, classify: async () => result("allow") };
    expect((await decideToolCall(policies, call("rm -rf ~"), { judge, judgeSettings: settings })).verdict).toBe("deny");
    expect((await decideToolCall(policies, call("git reset --hard"), { judge, judgeSettings: settings })).verdict).toBe("ask");
    const allowList: ResolvedToolPolicy = {
      id: "only-tests", name: "Only tests", builtIn: false,
      rules: [{ id: "tests", tools: ["bash"], effect: "allow", when: { "===": [{ var: "command" }, "npm test"] } }],
    };
    expect((await decideToolCall([...policies, allowList], call(), { judge, judgeSettings: settings })).verdict).toBe("deny");
  });

  it.each(["503 Service unavailable", "network error"])("retains ask on usable-model transient failure: %s", async (message) => {
    const decision = await decideToolCall(policies, call(), {
      judge: { available: () => true, classify: async () => { throw new Error(message); } }, judgeSettings: settings,
    });
    expect(decision.verdict).toBe("ask");
    expect(decision.outcomes[0]).toMatchObject({ error: message });
    expect(decision.judgeSkipped).toBeUndefined();
  });

  it("retains ask when catalogue checks themselves fail unexpectedly", async () => {
    const decision = await decideToolCall(policies, call(), {
      judge: { available: () => { throw new Error("catalogue failure"); }, classify: async () => result("allow") },
      judgeSettings: settings,
    });
    expect(decision.verdict).toBe("ask");
    expect(decision.outcomes[0]?.error).toBe("catalogue failure");
  });
});
