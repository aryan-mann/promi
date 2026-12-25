import { AgentDoc, type AgentChange, type ConversationId, type Tx } from "@promi/runtime/native";
import type { Api, Model } from "@promi/runtime/models";
import type { NativeToolModel, NativeToolModelFilter } from "@promi/runtime/plugins";

export type ToolModelFilters = ReadonlyMap<string, NativeToolModelFilter>;

/** Only plain model facts reach plugin code: never headers, keys or the Model object. */
export function toolModelFacts(model: Model<Api>): NativeToolModel {
  return Object.freeze({ provider: String(model.provider), api: String(model.api), id: String(model.id), baseUrl: typeof model.baseUrl === "string" ? model.baseUrl : "" });
}

/** True when the plugin's own filter allows this tool for the model. No model, or a filter
 * that throws or returns anything but `true`, means the tool isn't offered. */
export function toolAllowedForModel(filter: NativeToolModelFilter, model: Model<Api> | undefined): boolean {
  if (!model) return false;
  try { return filter(toolModelFacts(model)) === true; } catch { return false; }
}

/** Host composition applies this to the ACTUAL per-chat callable list at create, model
 * selection/fork and drained rebind. Never adds a missing or disabled tool. */
export function modelAvailableTools<T extends { name: string }>(tools: readonly T[], model: Model<Api> | undefined, filters: ToolModelFilters): T[] {
  return tools.filter(tool => { const filter = filters.get(tool.name); return !filter || toolAllowedForModel(filter, model); });
}

/** Root-service ONLY. Plugins own which models their limited tools support; the host owns
 * the callable filter. `selection` is the actual registered root tools for the TARGET model.
 * Never apply this to a child. Do not replace modelTools: its learned/deferred/add/remove
 * selection remains intact, even while a limited tool is not callable. AgentDoc is the public
 * native rewindable document used by configure itself. */
export async function applyModelLimitedToolSelection(tx: Tx, id: ConversationId, selection: AgentChange, limited: Iterable<string>) {
  const tools = selection.tools;
  if (!Array.isArray(tools)) throw new Error("Expected an exact host root callable selection");
  const names = [...new Set(limited)];
  if (names.length === 0) return;
  const offered = new Set(tools.map(tool => tool.name));
  const state = await tx.doc(AgentDoc, id);
  if (Array.isArray(state.tools)) {
    const retained = state.tools.filter(name => !names.includes(name));
    state.tools = [...retained, ...names.filter(name => offered.has(name))];
  } else {
    const retained = (state.tools?.remove ?? []).filter(name => !names.includes(name));
    const remove = [...retained, ...names.filter(name => !offered.has(name))];
    if (remove.length) state.tools = { remove };
    else delete state.tools;
  }
}
