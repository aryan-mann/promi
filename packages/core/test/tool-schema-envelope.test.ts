import { expect, it } from "vitest";
import { applyToolSchemaEnvelope, envelopeSchema } from "../src/core/vault/tool-schema-envelope.js";

const union = { anyOf: [
  { type: "object", properties: { kind: { const: "seconds" }, seconds: { type: "integer" } }, required: ["kind", "seconds"] },
  { type: "object", properties: { kind: { const: "subagents" } }, required: ["kind"] },
] };
const object = { type: "object", properties: { command: { type: "string" } } };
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
