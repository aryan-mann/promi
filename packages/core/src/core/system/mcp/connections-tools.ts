import { defineExtension, defineTool, schema, type ToolExecutionApi } from "@promi/runtime/native";

export const CONNECTION_TOOLS_EXTENSION = "promi.connections";

/** The calling chat, proven from the actual native task (root chat, subagent or MCP app). */
export interface ConnectionToolCaller {
  chatId: string; interactive: boolean; fromMcpApp?: boolean; assertCurrent(): void;
}

/** Core's own connection tools. Discovery is data-only: neither tool connects, authenticates
 * or starts a service. A human Reload connects approved definitions. */
export function createNativeConnectionTools(o: {
  authorize(api: ToolExecutionApi, ctx: Parameters<ToolExecutionApi["agent"]>[0]): Promise<ConnectionToolCaller>;
  status(): unknown;
  offerSignIn(server: string, chatId: string): unknown;
}) {
  const result = (value: unknown) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }] });
  return defineExtension({ name: CONNECTION_TOOLS_EXTENSION, tools: [defineTool({
    name: "connections_status", description: "Read current native connection states and finite tool counts. This tool never connects, authenticates or starts a service. Use app({ op: 'connections', action: 'reload', server? }) to reload connections.",
    parameters: schema.obj({}), replay: "safe", deferred: true,
    async execute(_args, api, ctx) {
      const caller = await o.authorize(api, ctx);
      caller.assertCurrent();
      return result(o.status());
    },
  }), defineTool({
    name: "connections_sign_in", description: "Offer a private sign-in card when a user wants to sign in to an existing connection that reports needs-auth. Use the exact server name from connections_status. Offering does not start sign-in. Do not ask for credentials or callback URLs. The human starts the card; there is no automatic retry.",
    parameters: schema.obj({ server: schema.str({ minLength: 1, maxLength: 256 }) }), replay: "unsafe", deferred: true,
    async execute(args, api, ctx) {
      const server = args.server.trim();
      if (!server) throw new Error("An exact connection name is required");
      const caller = await o.authorize(api, ctx);
      caller.assertCurrent();
      if (!caller.interactive || caller.fromMcpApp) throw new Error("Sign-in needs an interactive chat");
      return result(await o.offerSignIn(server, caller.chatId));
    },
  })] });
}
