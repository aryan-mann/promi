/**
 * Lossless tool-schema envelope for providers that need object parameters.
 *
 * Several Promi tools (subagents, schedule, wait, settings, plugins) declare a top-level union
 * (`anyOf` of object variants). OpenAI Responses accepts that. Vertex/Gemini rejects the whole
 * request ("parameters schema should be of type OBJECT"), and pi-ai's Anthropic path replaces it
 * with an empty object, so Claude sees no fields at all.
 *
 * Rule: never make a schema lossier to satisfy a provider. Change the envelope instead. For APIs
 * that need it, such a tool is sent as `{ type: "object", properties: { args: <original> } }`;
 * past calls are re-wrapped in the request and the model's calls are unwrapped on the way back,
 * so tools, history and the UI only ever see the real arguments.
 *
 * The same pass fills failed tool results that have no content: Anthropic rejects them, and one
 * in history breaks every later turn of the chat.
 */

const ARGS = "args";

/** APIs that take a top-level union as-is. Everything else gets the envelope. */
const UNION_APIS = new Set(["openai-responses", "openai-codex-responses", "azure-openai-responses"]);

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

export function needsEnvelope(parameters: unknown): boolean {
  return !isObject(parameters) || parameters.type !== "object";
}

export function envelopeSchema(parameters: unknown): Json {
  return { type: "object", properties: { [ARGS]: isObject(parameters) ? parameters : {} }, required: [ARGS], additionalProperties: false };
}

/** The real arguments inside a wrapped call. Partial or already-unwrapped arguments pass through. */
export function unwrapArguments(value: unknown): unknown {
  if (!isObject(value)) return value;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === ARGS && isObject(value[ARGS]) ? value[ARGS] : value;
}

const EMPTY_ERROR_TEXT = "(the tool failed with no output)";

function fillEmptyError(message: Json): void {
  if (message.role !== "toolResult" || message.isError !== true) return;
  const content = Array.isArray(message.content) ? message.content : [];
  const said = content.some(item => !isObject(item) || item.type !== "text" || String(item.text ?? "").trim() !== "");
  if (!said) message.content = [...content.filter(item => !(isObject(item) && item.type === "text")), { type: "text", text: EMPTY_ERROR_TEXT }];
}

function wrapTools(tools: unknown, wrapped: Set<string>): void {
  if (!Array.isArray(tools)) return;
  for (const tool of tools) {
    if (!isObject(tool) || typeof tool.name !== "string" || !needsEnvelope(tool.parameters)) continue;
    wrapped.add(tool.name);
    tool.parameters = envelopeSchema(tool.parameters);
  }
}

/**
 * Prepare a (cloned, mutable) request context for `api`. Returns a function that unwraps the
 * model's tool calls in a stream event, in place.
 */
export function applyToolSchemaEnvelope(api: string, context: unknown): (event: unknown) => void {
  const noop = () => {};
  if (!isObject(context)) return noop;
  const messages = Array.isArray(context.messages) ? context.messages : [];
  for (const message of messages) if (isObject(message)) fillEmptyError(message);
  if (UNION_APIS.has(api)) return noop;

  const wrapped = new Set<string>();
  wrapTools(context.tools, wrapped);
  for (const message of messages) if (isObject(message) && message.role === "system") wrapTools(message.toolsAdded, wrapped);
  if (wrapped.size === 0) return noop;

  for (const message of messages) {
    if (!isObject(message) || message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (isObject(block) && block.type === "toolCall" && typeof block.name === "string" && wrapped.has(block.name)) {
        block.arguments = { [ARGS]: isObject(block.arguments) ? block.arguments : {} };
      }
    }
  }

  const unwrapMessage = (message: unknown) => {
    if (!isObject(message) || !Array.isArray(message.content)) return;
    for (const block of message.content) {
      if (isObject(block) && block.type === "toolCall" && typeof block.name === "string" && wrapped.has(block.name)) {
        block.arguments = unwrapArguments(block.arguments);
      }
    }
  };
  return event => {
    if (!isObject(event)) return;
    unwrapMessage(event.partial);
    unwrapMessage(event.message);
    unwrapMessage(event.error);
    const call = event.toolCall;
    if (isObject(call) && typeof call.name === "string" && wrapped.has(call.name)) call.arguments = unwrapArguments(call.arguments);
  };
}
