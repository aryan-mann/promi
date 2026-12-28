import { expect, it } from "vitest";
import { fauxAssistantMessage, fauxToolCall, type Tool } from "@promi/runtime/models";
import { applyToolUsage, toolUsageHint } from "../src/core/models/tool-usage.js";
import { applyToolSchemaEnvelope, envelopeSchema } from "../src/core/vault/tool-schema-envelope.js";

const union = { anyOf: [
  { type: "object", properties: { kind: { const: "seconds" }, seconds: { type: "integer" } }, required: ["kind", "seconds"] },
  { type: "object", properties: { kind: { const: "subagents" } }, required: ["kind"] },
] };
const object = { type: "object", properties: { command: { type: "string" } } };

it.each(["anthropic-messages", "openai-responses"])("keeps %s usage outside tool validation during streaming and replay", api => {
  const wrapped = api === "anthropic-messages";
  const toolsAdded: Tool[] = [
    { name: "wait", description: "", parameters: union },
    { name: "plugin", description: "", parameters: { type: "object", properties: { usage: { type: "string", description: "Existing label" } } } },
    { name: "codemode", description: "", parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
      constrainedSampling: { type: "grammar", variants: { openai_lark: "start: /.+/" } } },
  ];
  const system = { role: "system" as const, content: "", timestamp: 0, toolsAdded };
  const ctx = { messages: [system] };
  const unwrap = applyToolSchemaEnvelope(api, ctx);
  const extract = applyToolUsage(ctx);
  const required = { required: expect.arrayContaining(["usage"]) };
  expect(toolsAdded[0]?.parameters).toMatchObject(wrapped ? required : { anyOf: [required, required] });
  expect(toolsAdded[1]?.parameters).toMatchObject({ properties: { usage: { description: "Existing label" } } });
  expect(toolsAdded[2]?.parameters).toMatchObject({ required: ["code"] });
  const args = { kind: "seconds", seconds: 5 };
  const call = fauxToolCall("wait", { usage: "Pause briefly", ...wrapped ? { args } : args });
  const plugin = fauxToolCall("plugin", { usage: "Keep my input" });
  const script = fauxToolCall("codemode", { code: "// @options: {}\n// @intent: Count rows\ntext(3)" });
  const message = fauxAssistantMessage([call, plugin, script]);
  const end = extract({ type: "toolcall_end", partial: message, toolCall: call, contentIndex: 0 });
  unwrap(end);
  const clean = { arguments: args, promiUsage: "Pause briefly" };
  expect(end).toMatchObject({ toolCall: clean, partial: { content: [clean, plugin, script] } });
  const done = extract({ type: "done", reason: "toolUse", message });
  unwrap(done);
  expect(done).toMatchObject({ message: { content: [clean, plugin, script] } });
  expect(toolUsageHint(script)).toEqual({ usageHint: "Count rows" });
  expect(call.arguments.usage).toBe("Pause briefly");
});
const context = () => ({ messages: [
  { role: "system", content: "", toolsAdded: [{ name: "wait", description: "", parameters: union }, { name: "bash", description: "", parameters: object }] },
  { role: "user", content: "hi" },
  { role: "assistant", content: [{ type: "toolCall", id: "1", name: "wait", arguments: { kind: "seconds", seconds: 5 } }, { type: "toolCall", id: "2", name: "bash", arguments: { command: "ls" } }] },
  { role: "toolResult", toolCallId: "2", toolName: "bash", content: [], isError: true },
] }) as any;

it("wraps union tools whole for APIs that need object parameters, and unwraps the model's calls", () => {
  const ctx = context();
  const unwrap = applyToolSchemaEnvelope("anthropic-messages", ctx);
  const [wait, bash] = ctx.messages[0].toolsAdded;
  expect(wait.parameters).toEqual(envelopeSchema(union));
  expect(wait.parameters.properties.args).toEqual(union);
  expect(bash.parameters).toEqual(object);
  expect(ctx.messages[2].content[0].arguments).toEqual({ args: { kind: "seconds", seconds: 5 } });
  expect(ctx.messages[2].content[1].arguments).toEqual({ command: "ls" });

  const call = { type: "toolCall", id: "3", name: "wait", arguments: { args: { kind: "subagents" } } };
  const event = { type: "toolcall_end", toolCall: call, partial: { content: [call] } };
  unwrap(event);
  expect(call.arguments).toEqual({ kind: "subagents" });
});

it("leaves union schemas alone for Responses APIs but always fills empty failed results", () => {
  const ctx = context();
  applyToolSchemaEnvelope("openai-responses", ctx);
  expect(ctx.messages[0].toolsAdded[0].parameters).toBe(ctx.messages[0].toolsAdded[0].parameters);
  expect(ctx.messages[0].toolsAdded[0].parameters).toEqual(union);
  expect(ctx.messages[3].content).toEqual([{ type: "text", text: "(the tool failed with no output)" }]);
});
