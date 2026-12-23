import { AsyncLocalStorage } from "node:async_hooks";
import { StreamableHTTPClientTransport, type ElicitRequestFormParams } from "@modelcontextprotocol/client";
import { mcpObject } from "@promi/runtime/plugins";
import type { InteractionBroker } from "../../state/interaction-broker.js";
import type { Manager } from "./adapter.js";

type Route = Awaited<ReturnType<Manager["connect"]>>;
interface Caller {
  chatId: string;
  signal: AbortSignal;
  check(): void;
  assertSafe(value: unknown): Promise<void>;
}
type RunWithCaller = <T>(caller: Caller, work: () => Promise<T>) => Promise<T>;
const unavailable = () => new Error("MCP form has no active interactive caller");

// Preserve the previous host's finite form policy. Upstream collects and validates the answers.
function validateForm(params: ElicitRequestFormParams) {
  mcpObject(params, 16 * 1024);
  const schema = params.requestedSchema;
  const fields = Object.entries(schema.properties);
  if (Object.keys(schema).some(key => !["type", "properties", "required", "additionalProperties"].includes(key)) ||
      ("additionalProperties" in schema && schema.additionalProperties !== false) ||
      !fields.length || fields.length > 8 || schema.required?.some(key => !Object.hasOwn(schema.properties, key))) {
    throw new Error("Invalid MCP form");
  }
  for (const [key, field] of fields) {
    if (!key || Object.hasOwn(Object.prototype, key) || key.length > 128 || Object.keys(field).some(k => !["type", "enum", "title", "description"].includes(k))) {
      throw new Error("Unsupported MCP form field");
    }
    if (field.type === "boolean" && !("enum" in field)) continue;
    if (field.type === "string" && "enum" in field && field.enum.length && field.enum.length <= 20 &&
        field.enum.every(value => value.length <= 256) && new Set(field.enum).size === field.enum.length) continue;
    throw new Error("MCP forms support yes/no and multiple-choice fields");
  }
}

export class NativeMcpElicitation {
  private readonly bindings = new WeakMap<Route["client"], RunWithCaller>();
  private readonly prompt = new AsyncLocalStorage<Caller>();

  constructor(private readonly manager: Manager, interactions: InteractionBroker) {
    manager.setElicitationConfig({ allowUrl: false, ui: {
      select: async (title: string, options: string[]) => {
        const caller = this.prompt.getStore();
        if (!caller) throw unavailable();
        caller.check();
        const reply = await interactions.request({ kind: "select", sessionId: caller.chatId, title, options }, caller.signal);
        caller.check();
        return reply.status === "submitted" ? reply.value : undefined;
      },
      input: async () => { throw new Error("Free text is unavailable in MCP forms"); },
      notify: (message: string, level?: "info" | "warning" | "error") => {
        const caller = this.prompt.getStore();
        if (caller) { caller.check(); interactions.notify(caller.chatId, message, level); }
      },
    } });
  }

  bind(name: string, route: Route, retire: () => void): RunWithCaller {
    const existing = this.bindings.get(route.client);
    if (existing) return existing;
    type Call = { caller: Caller; stop: AbortController; prompts: number };
    type Leg = { id: string | number; call: Call };
    const issuing = new AsyncLocalStorage<Call | undefined>();
    const post = new AsyncLocalStorage<Leg | undefined>();
    const pending = new Map<string | number, Call>();
    const { client, transport } = route;
    const incoming = new Map<string | number, Call | undefined>();
    const streamableHttp = transport instanceof StreamableHTTPClientTransport;
    const receive = transport.onmessage;
    if (!receive) throw new Error("MCP transport is not connected");
    const send = transport.send.bind(transport);
    // Observe the SDK's public transport boundary. Legacy HTTP callbacks arrive on the
    // tool's POST stream. Modern input_required is a response to an exact outgoing ID.
    // A stdio push or the HTTP notification stream supplies neither kind of ownership.
    transport.send = async (message, options) => {
      if (("result" in message || "error" in message) && message.id !== undefined && incoming.has(message.id)) {
        const original = incoming.get(message.id);
        incoming.delete(message.id);
        if ("result" in message && message.result.action === "accept") {
          if (!original) throw unavailable();
          original.stop.signal.throwIfAborted();
          original.caller.signal.throwIfAborted();
          original.caller.check();
        }
      }
      const call = issuing.getStore();
      let leg: Leg | undefined;
      if (call && "method" in message && "id" in message && message.method === "tools/call") {
        call.stop.signal.throwIfAborted();
        call.caller.signal.throwIfAborted();
        call.caller.check();
        pending.set(message.id, call);
        if (streamableHttp) leg = { id: message.id, call };
      }
      return issuing.run(undefined, () => post.run(leg, () => send(message, options)));
    };
    transport.onmessage = (message, extra) => {
      const leg = post.getStore();
      let call: Call | undefined;
      if ("result" in message || "error" in message) {
        if (message.id !== undefined) {
          const original = pending.get(message.id);
          pending.delete(message.id);
          if ("result" in message && message.result.resultType === "input_required" &&
              (!streamableHttp || (leg && leg.id === message.id && leg.call === original))) call = original;
          else original?.stop.abort();
        }
      } else if (message.method === "elicitation/create" && "id" in message) {
        // A duplicate live callback ID makes it impossible to address either reply.
        if (incoming.has(message.id)) { retire(); return; }
        if (leg && pending.get(leg.id) === leg.call) call = leg.call;
        incoming.set(message.id, call);
      }
      post.run(undefined, () => issuing.run(call, () => receive.call(transport, message, extra)));
    };

    client.setRequestHandler("elicitation/create", async (request, ctx) => {
      const call = issuing.getStore();
      if (!call || call.stop.signal.aborted) return { action: "cancel" };
      if (request.params.mode === "url" || request.params.task || ++call.prompts > 4) throw new Error("Unsupported MCP elicitation");
      const params = request.params;
      const caller = call.caller;
      const signal = AbortSignal.any([caller.signal, call.stop.signal, ctx.mcpReq.signal]);
      const check = () => { signal.throwIfAborted(); caller.check(); };
      check();
      validateForm(params);
      await caller.assertSafe({ elicitationRequest: params });
      check();
      const result = await this.prompt.run({ ...caller, signal, check }, () =>
        this.manager.promptFormElicitation(name, params, signal));
      check();
      if (!result) throw unavailable();
      if (result.action === "accept") await caller.assertSafe({ elicitationResponse: result.content });
      check();
      return result;
    });

    const run: RunWithCaller = async (caller, work) => {
      const call: Call = { caller, stop: new AbortController(), prompts: 0 };
      try { return await issuing.run(call, work); }
      finally {
        call.stop.abort();
        for (const [id, owner] of pending) if (owner === call) pending.delete(id);
      }
    };
    this.bindings.set(client, run);
    return run;
  }
}
