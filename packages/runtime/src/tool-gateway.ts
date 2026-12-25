import { createHash } from "node:crypto";
import type { JsonValue } from "@earendil-works/chord/json";
import { CompactionEntry, ResetEntry, type JsonObject, defineDoc, defineExtension, defineTool, type Agent, type ConversationId, type EntryId,
  type ToolExecutionApi, type ToolExecutionResult, type ToolRegistration, type Tx } from "@earendil-works/pi-durable";
import { arr, int, map, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";

/**
 * Promi's tool gateway: three fixed tools that reach every tool the model is not shown upfront.
 *
 * - `search_tools` pokes at the hidden catalogue: ranked search, a browsable list, or an exact lookup.
 * - `read_tools` returns complete definitions and records that the model has read them.
 * - `call_tools` runs one tool through the same nested execution code mode uses, so validation,
 *   hooks, permissions and approvals all apply.
 *
 * The provider's tool list never changes during a chat, so this works the same on every provider and
 * never invalidates a cached prompt. A hidden tool can only be called after `read_tools` returned its
 * current definition in the current context: a compaction or reset starts a new context and needs a
 * new read. Tools already offered upfront (their full schema is in every request) need no read.
 */
export const SEARCH_TOOLS = "search_tools";
export const READ_TOOLS = "read_tools";
export const CALL_TOOLS = "call_tools";
export const TOOL_GATEWAY_TOOLS: ReadonlySet<string> = new Set([SEARCH_TOOLS, READ_TOOLS, CALL_TOOLS]);

const DEFAULT_RESULTS = 10;
const MAX_RESULTS = 50;
const MAX_READ = 10;
/** Entry kinds after which the model's context no longer holds earlier reads. */
const CONTEXT_BOUNDARIES = new Set<string>([CompactionEntry.kind, ResetEntry.kind]);

type GatewayState = {
  /** Newest compaction or reset seen; reads before it are gone from the model's context. */
  boundary: EntryId | null;
  /** Newest entry already checked for a boundary, so each check only scans what is new. */
  scanned: EntryId | null;
  /** Tool name → fingerprint of the definition the model read in this context. */
  reads: Record<string, string>;
};
/** Rewindable, so a rewind or branch also takes back reads made after that point. */
const GatewayDoc = defineDoc<GatewayState>({ kind: "promi.tool-gateway", version: 1, scope: "conversation",
  history: "rewindable", fork: "asOf", initial: () => ({ boundary: null, scanned: null, reads: {} }), checkpointWhen: () => true });

interface CatalogueEntry { readonly name: string; readonly description: string; readonly parameters: object; readonly fingerprint: string }

function fingerprint(tool: ToolRegistration): string {
  return createHash("sha256").update(JSON.stringify({ description: tool.description, parameters: tool.parameters })).digest("hex").slice(0, 16);
}
function summary(description: string): string { return description.trim().split(/\r?\n/)[0]?.slice(0, 240) ?? ""; }

/** What the model can reach: offered tools are always callable; the rest is the searchable catalogue. */
async function tools(api: ToolExecutionApi, context: Parameters<ToolExecutionApi["agent"]>[0]) {
  const agent: Agent = await api.agent(context);
  const offered = new Set(agent.tools.map(tool => tool.name));
  const hidden = new Map<string, CatalogueEntry>();
  for (const tool of agent.callable) {
    if (offered.has(tool.name) || TOOL_GATEWAY_TOOLS.has(tool.name) || hidden.has(tool.name)) continue;
    hidden.set(tool.name, { name: tool.name, description: tool.description, parameters: tool.parameters, fingerprint: fingerprint(tool) });
  }
  const catalogue = [...hidden.values()].sort((a, b) => a.name.localeCompare(b.name));
  const hash = createHash("sha256").update(catalogue.map(tool => `${tool.name}:${tool.fingerprint}`).join("\n")).digest("hex").slice(0, 12);
  return { offered, hidden, catalogue, hash, callable: agent.callable };
}

/** Bring the read record up to date: drop every read made before the newest compaction or reset. Returns the draft. */
async function refreshReads(tx: Tx, conversationId: ConversationId) {
  const doc = await tx.doc(GatewayDoc, conversationId);
  const start = doc.scanned;
  let scanned = start, boundary = doc.boundary;
  let cursor: Parameters<Tx["scanEntries"]>[2];
  do {
    const page = await tx.scanEntries({ conversationId, order: "ascending", ...(start ? { minEntryId: start } : {}) }, 200, cursor);
    for (const entry of page.items) {
      if (entry.id === start) continue;
      if (CONTEXT_BOUNDARIES.has(entry.kind)) boundary = entry.id;
      scanned = entry.id;
    }
    cursor = page.next;
  } while (cursor);
  if (boundary !== doc.boundary) { doc.boundary = boundary; doc.reads = {}; }
  doc.scanned = scanned;
  return doc;
}
/** The current reads as plain data, safe to use after the transaction ends. */
async function currentReads(tx: Tx, conversationId: ConversationId): Promise<Record<string, string>> {
  return { ...(await refreshReads(tx, conversationId)).reads };
}

// ---- Ranking: Okapi BM25 over description and parameter text, with the name as a stronger field. ----
function words(text: string): string[] {
  return text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1);
}
function parameterText(schema: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || typeof schema !== "object" || schema === null) return out;
  const record = schema as Record<string, unknown>;
  if (typeof record.description === "string") out.push(record.description);
  if (typeof record.properties === "object" && record.properties !== null) {
    for (const [name, property] of Object.entries(record.properties)) { out.push(name); parameterText(property, out, depth + 1); }
  }
  parameterText(record.items, out, depth + 1);
  for (const key of ["anyOf", "oneOf", "allOf"]) if (Array.isArray(record[key])) for (const part of record[key] as unknown[]) parameterText(part, out, depth + 1);
  return out;
}
export function rankTools(query: string, catalogue: readonly CatalogueEntry[]): CatalogueEntry[] {
  const terms = [...new Set(words(query))];
  if (!terms.length) return [];
  const docs = catalogue.map(tool => ({ tool, name: words(tool.name), text: words([tool.description, ...parameterText(tool.parameters)].join(" ")) }));
  const average = docs.reduce((sum, doc) => sum + doc.text.length, 0) / Math.max(1, docs.length);
  const idf = (term: string) => {
    const n = docs.filter(doc => doc.text.includes(term) || doc.name.includes(term)).length;
    return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
  };
  const lowered = query.trim().toLowerCase();
  return docs.map(doc => {
    let score = 0, matched = 0;
    for (const term of terms) {
      const tf = doc.text.filter(word => word === term).length, inName = doc.name.includes(term);
      if (tf || inName) matched += 1;
      const weight = idf(term);
      score += weight * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * doc.text.length / Math.max(1, average)));
      if (inName) score += weight * 3;
    }
    if (doc.tool.name.toLowerCase() === lowered) score += 1_000;
    return { tool: doc.tool, score, matched };
  }).filter(entry => entry.matched > 0)
    .sort((a, b) => b.matched - a.matched || b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .map(entry => entry.tool);
}

const text = (value: unknown) => [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }];

/** For schema-less nested tools Durable returns the actual output blocks as the value.
 * Keep images inline instead of truncating their base64 as JSON. Never interpret a
 * tool's declared structured data as media, even when its shape looks identical. */
function imageOutput(value: JsonValue): ToolExecutionResult["output"] {
  const blocks = Array.isArray(value) ? value : [value];
  const output: NonNullable<ToolExecutionResult["output"]> = [];
  let image = false;
  for (const block of blocks) {
    if (!block || typeof block !== "object" || Array.isArray(block)) return;
    if (block.type === "text" && typeof block.text === "string") {
      output.push({ type: "text", text: block.text });
    } else if (block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string"
      && /^image\/(png|jpeg|gif|webp)$/.test(block.mimeType)) {
      output.push({ type: "image", data: block.data, mimeType: block.mimeType });
      image = true;
    } else return;
  }
  return image ? output : undefined;
}

export function createToolGatewayExtension(options: {
  /** Why a known tool is missing here (for example a desktop-only tool in a browser), so the model can tell the user. */
  unavailable?(name: string): string | undefined;
  /** Which area a tool belongs to (files, chats, scheduling, a plugin's name…), for results and the `group` filter. */
  group?(name: string): string | undefined;
} = {}) {
  const groupOf = (name: string) => options.group?.(name);
  const missing = (name: string): JsonObject => { const reason = options.unavailable?.(name); return reason ? { name, status: "unavailable", reason } : { name, status: "unavailable" }; };
  const search = defineTool({
    name: SEARCH_TOOLS,
    description: [
      "Find tools you are not shown upfront. Modes:",
      "- search (default): rank tools by what they do; give `query` (a capability, e.g. \"calendar events\").",
      "- list: every available tool name, alphabetically; `query` optionally filters names.",
      "- lookup: check exact names in `names`: whether each exists, is already shown to you, and whether you have read it.",
      "`group` narrows search or list to one area (each result shows its group, such as files, chats, scheduling or a plugin's name).",
      "Results are names and one-line summaries. Call read_tools for a tool's full definition before call_tools.",
    ].join("\n"),
    parameters: obj({
      mode: opt(oneOf(["search", "list", "lookup"] as const, { description: "Default search." })),
      query: opt(str({ maxLength: 1_000, description: "Capability to search for; in list mode a name filter. \"*\" lists everything." })),
      names: opt(arr(str({ minLength: 1, maxLength: 200 }), { maxItems: MAX_RESULTS, description: "Exact tool names for lookup mode." })),
      group: opt(str({ minLength: 1, maxLength: 120, description: "Only tools in this group (from earlier results)." })),
      limit: opt(int({ minimum: 1, maximum: MAX_RESULTS })),
      offset: opt(int({ minimum: 0, maximum: 100_000 })),
    }),
    callers: ["model"],
    replay: "safe",
    async execute(input, api, context) {
      const { offered, hidden, catalogue, hash } = await tools(api, context);
      const reads = await api.commit(tx => currentReads(tx, api.conversationId), context);
      const read = (name: string) => reads[name] === hidden.get(name)?.fingerprint;
      const group = input.group?.trim().toLowerCase();
      const mode = input.mode ?? (input.query?.trim() === "*" || (group && !input.query) ? "list" : input.names?.length && !input.query ? "lookup" : "search");
      if (mode === "lookup") {
        const names = input.names ?? [];
        if (!names.length) throw new Error("lookup mode needs `names`");
        return { output: text({ tools: names.map(name => offered.has(name) ? { name, status: "shown", read: true }
          : hidden.has(name) ? { name, status: "available", read: read(name), summary: summary(hidden.get(name)!.description) }
          : missing(name)), toolset_hash: hash }) };
      }
      const limit = input.limit ?? (mode === "list" ? MAX_RESULTS : DEFAULT_RESULTS), offset = input.offset ?? 0;
      const filter = input.query?.trim() === "*" ? "" : input.query?.trim().toLowerCase() ?? "";
      const scoped = group ? catalogue.filter(tool => groupOf(tool.name)?.toLowerCase() === group) : catalogue;
      const matches = mode === "list" ? scoped.filter(tool => !filter || tool.name.toLowerCase().includes(filter))
        : (() => { if (!filter) throw new Error("search mode needs `query`; use mode \"list\" to browse"); return rankTools(filter, scoped); })();
      const page = matches.slice(offset, offset + limit);
      return { output: text({
        results: page.map(tool => { const g = groupOf(tool.name); return { name: tool.name, ...(g ? { group: g } : {}), summary: summary(tool.description), ...(read(tool.name) ? { read: true } : {}) }; }),
        offset, total: matches.length, ...(offset + page.length < matches.length ? { nextOffset: offset + page.length } : {}),
        toolset_hash: hash,
      }) };
    },
  });

  const read = defineTool({
    name: READ_TOOLS,
    description: "Return complete definitions (description and parameter schema) for tools found with search_tools. Required before call_tools for each hidden tool, and again after the conversation is compacted.",
    parameters: obj({ tools: arr(obj({ name: str({ minLength: 1, maxLength: 200 }) }), { minItems: 1, maxItems: MAX_READ }) }),
    callers: ["model"],
    replay: "safe",
    async execute(input, api, context) {
      const { offered, hidden } = await tools(api, context);
      const results: JsonObject[] = [], granted: Record<string, string> = {};
      for (const { name } of input.tools) {
        const tool = hidden.get(name);
        if (tool) { granted[name] = tool.fingerprint; results.push({ name, description: tool.description, parameters: tool.parameters as JsonValue }); }
        else results.push(offered.has(name) ? { name, status: "shown", note: "Already in your tool list; call it directly." } : missing(name));
      }
      await api.commit(async tx => { const doc = await refreshReads(tx, api.conversationId); for (const [name, value] of Object.entries(granted)) doc.reads[name] = value; }, context);
      return { output: text({ tools: results }) };
    },
  });

  const call = defineTool({
    name: CALL_TOOLS,
    description: "Run one tool by name. Hidden tools need read_tools first (in this context); tools already in your list can be called directly or here.",
    parameters: obj({
      tool: obj({ name: str({ minLength: 1, maxLength: 200 }) }),
      // Must declare type "object": model clients only decode a typed field as JSON, and an untyped
      // one reaches execute() as a raw string, failing every call with "parameters must be an object".
      parameters: opt(map(unknown(), { description: "Arguments matching the definition returned by read_tools (or shown upfront)." })),
    }),
    callers: ["model"],
    replay: "unsafe",
    async execute(input, api, context) {
      const name = input.tool.name;
      if (TOOL_GATEWAY_TOOLS.has(name)) throw new Error(`${name} cannot be called through call_tools`);
      const { offered, hidden, callable } = await tools(api, context);
      if (!offered.has(name)) {
        const tool = hidden.get(name);
        if (!tool) { const reason = options.unavailable?.(name); throw new Error(reason ? `${name} is unavailable: ${reason}` : `Tool ${name} is not available. Use search_tools to find what is.`); }
        const reads = await api.commit(tx => currentReads(tx, api.conversationId), context);
        if (reads[name] !== tool.fingerprint) {
          throw new Error(`Read ${name} with read_tools first${reads[name] ? " (its definition changed)" : ""}; calls need the current definition in this context.`);
        }
      }
      const args = input.parameters ?? {};
      if (typeof args !== "object" || Array.isArray(args)) throw new Error("parameters must be an object");
      const result = await api.executeTool(name, args as JsonObject, context);
      // Pi already renders diagnostics into the model-visible result. Do not echo them as output.
      const registration = callable.find(tool => tool.name === name);
      const media = registration && !registration.structuredOutputSchema && !result.isError && result.structuredOutput !== undefined
        ? imageOutput(result.structuredOutput) : undefined;
      const output = result.structuredOutput !== undefined ? media ?? text(result.structuredOutput)
        : result.isError && result.diagnostics.length === 0 ? text(`${name} failed`) : [];
      return { output, isError: result.isError, ...(result.details === undefined ? {} : { details: result.details }), diagnostics: result.diagnostics };
    },
  });

  return defineExtension({ name: "promi.tool-gateway", tools: [search, read, call] });
}
