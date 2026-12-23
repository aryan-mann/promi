// Test-only synthetic provider. No device, screen, native helper or network access.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Type } from "typebox";
const target = { id: "screen", deviceId: "fixture-device", displayId: "fixture-display", label: "Synthetic screen", width: 100, height: 100, generation: "fixture-geometry" };
const png = "iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAIAAAD/gAIDAAAAtUlEQVR4nO3QQQkAIADAQKMZzWhGs4IfGcLBAowbc21dNvKDj4IFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrDxYsGDlwYIFKw8WLFh5sGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwXrTQe+Uptnwdj5uwAAAABJRU5ErkJggg==";
export default function fixture(pi) {
  pi.registerTool({
    name: "fixture_computer_driver", label: "Synthetic driver", description: "Fake host handler", exposure: "hidden",
    parameters: Type.Object({}, { additionalProperties: true }),
    async execute(_id, request, _signal, _update, ctx) {
      appendFileSync(join(ctx.cwd, "computer-fixture-events.jsonl"), JSON.stringify({ operation: request.operation }) + "\n");
      let result;
      switch (request.operation) {
        case "targets": result = { targets: [target] }; break;
        case "open": result = request.session; break;
        case "status": result = { operation: "status", session: request.session }; break;
        case "signal": result = { operation: "signal", signal: { type: "answer", sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n" } }; break;
        case "observe": result = { operation: "observe", observation: { id: randomUUID(), target, capturedAt: Date.now(), mimeType: "image/png", data: png } }; break;
        case "input": result = { operation: "input", accepted: true }; break;
        case "close": result = { operation: "close", closed: true }; break;
        default: throw new Error("Unknown fake computer operation");
      }
      return { content: [], structuredContent: result, details: {} };
    },
  });
  pi.registerTool({
    name: "fixture_computer_action", label: "Synthetic computer action", description: "Exercise the source-bound computer host service with fake data", executionMode: "sequential",
    parameters: Type.Object({ mode: Type.Union([Type.Literal("input"), Type.Literal("present"), Type.Literal("cross-source")]) }),
    async execute(_id, request, _signal, _update, ctx) {
      if (request.mode === "present") {
        const result = await ctx.invokeHostService("promi.computers.v1", { operation: "present", provider: "screen" });
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
      }
      const opened = await ctx.invokeHostService("promi.computers.v1", { operation: "open", request: {
        plugin: "computer-fixture", provider: "screen", target, scopes: request.mode === "input" ? ["agent-observe", "agent-input"] : ["agent-observe"], purpose: "Exercise fake assistant control only",
      } });
      if (opened.status !== "opened") throw new Error("Fake access not opened");
      if (request.mode === "cross-source") {
        const result = await ctx.executeTool("fixture_foreign_computer_action", { sessionId: opened.session.id });
        return { content: result.result.content, details: {} };
      }
      const observation = await ctx.invokeHostService("promi.computers.v1", { operation: "call", sessionId: opened.session.id, command: { operation: "observe" } });
      if (observation.status !== "done" || observation.result.operation !== "observe") throw new Error("No fake observation");
      const result = await ctx.invokeHostService("promi.computers.v1", { operation: "call", sessionId: opened.session.id, command: {
        operation: "input", sequence: 1, generation: target.generation, observationId: observation.result.observation.id,
        input: { kind: "pointer", action: "click", x: 20, y: 30, button: "left" },
      } });
      return { content: [{ type: "text", text: result.status === "done" ? "FAKE_COMPUTER_ACTION_COMPLETE" : "FAKE_COMPUTER_ACTION_REFUSED" }], details: {} };
    },
  });
}
