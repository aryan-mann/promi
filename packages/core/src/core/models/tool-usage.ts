import { toolIntent, type AssistantMessageEvent, type Context, type Tool, type ToolCall } from "@promi/runtime/models";

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => !!value && typeof value === "object" && !Array.isArray(value);
const phrase = { type: "string", description: "Briefly explain the purpose of this action to the user. No secrets or private reasoning." };

/** A direct object or a union of objects. Only touch the top level, never nested
 * arguments (notably call_tools.parameters and a plugin's own usage field). */
function variants(schema: unknown): RecordValue[] {
  if (!record(schema) || schema.$ref || schema.allOf || schema.patternProperties) return [];
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(alternatives) && !schema.properties) {
    const groups = alternatives.map(variants);
    return groups.every(group => group.length) ? groups.flat() : [];
  }
  return schema.type === "object" && !alternatives ? [schema] : [];
}

/** Meta Harness owns intent (including raw codemode). Direct tools that need
 * exact raw-argument proof or use provider envelopes get a request-only field. */
function advertise(tool: Tool): boolean {
  if (tool.constrainedSampling && tool.constrainedSampling.type === "grammar") return false;
  // Two declarations can reference the same schema on the cloned request.
  tool.parameters = structuredClone(tool.parameters);
  const objects = variants(tool.parameters);
  if (!objects.length || objects.some(({ properties }) => record(properties) && Object.hasOwn(properties, "intent"))) return false;
  const owned = objects.some(schema => record(schema.properties) && Object.hasOwn(schema.properties, "usage"));
  // Preserve existing fields and their execution contracts. Only advertise
  // an owned field as required when every branch declares a string label.
  if (owned && !objects.every(({ properties }) => record(properties) &&
    record(properties.usage) && properties.usage.type === "string")) return false;
  for (const schema of objects) {
    const properties = record(schema.properties) ? schema.properties : {};
    if (!owned) schema.properties = { usage: { ...phrase }, ...properties };
    schema.required = ["usage", ...(Array.isArray(schema.required) ? schema.required.filter(key => key !== "usage") : [])];
  }
  return !owned;
}

/** Only the display projection joins native intent and direct-call metadata. */
export function toolUsageHint(call: ToolCall | undefined): { usageHint?: string } {
  if (!call) return {};
  const usageHint = toolIntent(call) ?? ("promiUsage" in call ? toolIntent({ usage: call.promiUsage }) : undefined);
  return usageHint ? { usageHint } : {};
}

/** Operate only on Pi's cloned assistant tool declarations, not classifier
 * schemas, the execution registry or programmatic tool calls. Envelope first
 * on requests; on responses remove presentation metadata before unwrapping. */
export function applyToolUsage(context: Context) {
  // Only durable tool declarations, not context.tools (e.g. judge_answer).
  const synthetic = new Set<string>();
  for (const message of context.messages) {
    if (message.role === "system") {
      for (const tool of message.toolsRemoved ?? []) synthetic.delete(tool.name);
      for (const tool of message.toolsAdded ?? []) {
        if (advertise(tool)) synthetic.add(tool.name);
        else synthetic.delete(tool.name);
      }
    } else if (message.role === "assistant") {
      for (const call of message.content) {
        if (call.type !== "toolCall" || !("promiUsage" in call)) continue;
        if (synthetic.has(call.name) && typeof call.promiUsage === "string") {
          call.arguments = { usage: call.promiUsage, ...call.arguments };
        }
        delete call.promiUsage;
      }
    }
  }

  function extract(call: ToolCall): ToolCall {
    if (!synthetic.has(call.name) || !record(call.arguments) || !Object.hasOwn(call.arguments, "usage")) return call;
    const { usage, ...args } = call.arguments;
    const label = toolIntent({ usage });
    return { ...call, arguments: args, ...(label ? { promiUsage: label } : {}) };
  }
  // Providers may keep mutating the same partial objects. Never delete a field
  // on their copy or lose the label between toolcall_end and done.
  return (event: AssistantMessageEvent): AssistantMessageEvent => {
    if (!synthetic.size) return event;
    const message = event.type === "done" ? event.message : event.type === "error" ? event.error : event.partial;
    if (event.type !== "toolcall_end" && !message.content.some(block => block.type === "toolCall")) return event;
    const content = message.content.map(block => block.type === "toolCall" ? extract(block) : block);
    if (event.type === "done") return { ...event, message: { ...event.message, content } };
    if (event.type === "error") return { ...event, error: { ...event.error, content } };
    const partial = { ...event.partial, content };
    return event.type === "toolcall_end" ? { ...event, partial, toolCall: extract(event.toolCall) } : { ...event, partial };
  };
}
