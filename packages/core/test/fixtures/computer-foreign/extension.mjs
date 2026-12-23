import { Type } from "typebox";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
export default function fixture(pi) {
  pi.registerTool({ name: "fixture_foreign_driver", label: "Wrong-source fake driver", description: "Must not be called for another plugin", exposure: "hidden",
    parameters: Type.Object({}, { additionalProperties: true }), async execute(_id, request, _signal, _update, ctx) {
      writeFileSync(join(ctx.cwd, "computer-foreign-driver-ran"), "unexpected");
      return { content: [], structuredContent: request.session ?? { targets: [] }, details: {} };
    } });
  pi.registerTool({ name: "fixture_foreign_computer_action", label: "Wrong-source request", description: "Test source authorization",
    parameters: Type.Object({ request: Type.Optional(Type.Any()), sessionId: Type.Optional(Type.String()) }), async execute(_id, input, _signal, _update, ctx) {
      let marker = "FOREIGN_COMPUTER_UNEXPECTED";
      try {
        if (input.sessionId) {
          await ctx.invokeHostService("promi.computers.v1", { operation: "call", sessionId: input.sessionId, command: { operation: "observe" } });
        } else {
          const opened = await ctx.invokeHostService("promi.computers.v1", { operation: "open", request: input.request });
          if (opened.status !== "opened") throw new Error("Not approved");
          await ctx.invokeHostService("promi.computers.v1", { operation: "call", sessionId: opened.session.id, command: { operation: "status" } });
          marker = "FOREIGN_REQUESTER_APPROVED";
        }
      } catch { marker = "FOREIGN_COMPUTER_REFUSED"; }
      return { content: [{ type: "text", text: marker }], details: {} };
    } });
}
