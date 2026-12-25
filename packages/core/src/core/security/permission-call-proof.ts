import { promiUiInputSchema } from "@promi/protocol";
import { canonical, type PermissionPolicy } from "@promi/runtime";
import { AssistantEntry, GenerationTask, NestedCallDoc, ToolTask,
  type ConversationId, type EntryId, type JsonValue, type TaskId, type Tx } from "@promi/runtime/native";

export type PermissionPhase = Parameters<PermissionPolicy>[3];
type Call = Parameters<PermissionPolicy>[0];
const denied = () => new Error("Native permission call/entry/phase ownership changed");
const object = (v: JsonValue | undefined) => typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;

/** Reads ONLY through the caller's existing native transaction. No surrogate assistant,
 * schema cast or manufactured execution API. A validated native input key is used
 * ONLY for lookup, never as authority: the returned actual entry and generating
 * task/round membership authenticate the route, independently of transcript distance.
 * Raw provenance and effective policy arguments are intentionally different contracts:
 * prepareArguments, validation/coercion and earlier hooks precede mandatory permissions.
 */
export async function proveNativePermissionCall(tx: Tx, caller: TaskId, conversation: ConversationId,
  call: Call, phase: PermissionPhase, appOwned = false): Promise<string> {
  const task = await tx.task(caller), owned = await tx.conversation(conversation);
  if (!task || task.kind !== ToolTask.definition.name || task.conversationId !== conversation || task.abortRequested ||
    task.state.status !== "running" || !owned || Boolean(owned.owner) !== appOwned || !task.owner || !["initial", "after-approval", "execution"].includes(phase)) throw denied();
  const input = object(task.input), checkpoint = object(task.state.checkpoint);
  if (!input || !checkpoint || (phase === "execution" ? checkpoint.phase !== "execute" : checkpoint.phase !== "call")) throw denied();
  if (phase === "execution" && canonical(checkpoint.arguments) !== canonical(call.arguments)) throw denied();
  const parent = await tx.task(task.owner);
  if (!parent || parent.conversationId !== conversation || parent.abortRequested || parent.state.status === "terminal" || parent.state.status === "completing") throw denied();
  let original: unknown;
  if (input.kind === "nested") {
    if (call.name === "promi_ui") throw denied();
    const raw = object(input.call);
    if (!raw || raw.type !== "toolCall" || raw.name !== call.name || raw.id !== call.id || input.parent !== parent.id ||
      typeof input.key !== "string" || typeof input.parentCallId !== "string" ||
      call.parent?.taskId !== parent.id || call.parent.callId !== input.parentCallId) throw denied();
    const slot = await tx.doc(NestedCallDoc, parent.id, input.key, null);
    if (slot.taskId !== caller) throw denied();
    original = input;
  } else if (!appOwned && input.kind === "model") {
    if (input.unoffered !== undefined || typeof input.assistant !== "number" || !Number.isSafeInteger(input.assistant) || input.assistant < 1 || typeof input.callId !== "string" ||
      input.callId !== call.id || call.parent !== undefined || parent.kind !== GenerationTask.definition.name) throw denied();
    const round = object(parent.state.checkpoint);
    if (!round || round.phase !== "tools" || round.assistant !== input.assistant || !Array.isArray(round.tools) || !round.tools.includes(caller) ||
      parent.state.status !== "waiting" || !parent.state.on.includes(caller)) throw denied();
    // The narrow cast supplies a validated lookup key, just as native timer-key
    // lookup does. All authority below comes from the real returned record and
    // original native generation/task membership, not from the number or cast.
    const entry = await tx.entry(input.assistant as EntryId);
    if (!entry || !AssistantEntry.is(entry) || entry.conversationId !== conversation || entry.byTaskId !== parent.id) throw denied();
    const message = entry.model?.[0];
    if (message?.role !== "assistant") throw denied();
    const calls = message.content.filter(c => c.type === "toolCall" && c.id === input.callId);
    if (calls.length !== 1 || calls[0]?.type !== "toolCall" || calls[0].name !== call.name) throw denied();
    // Unlike ordinary tools, promi_ui presents the assistant entry itself. A hook
    // must not validate a different display and publish success for the original.
    if (call.name === "promi_ui" && (parent.owner !== undefined ||
        canonical(promiUiInputSchema.parse(calls[0].arguments)) !== canonical(call.arguments))) throw denied();
    original = { input, entry: entry.id, by: parent.id, call: calls[0] };
  } else throw denied();
  // Ordinary tools need not have matching raw and effective arguments.
  // They are pinned independently; later phases must preserve both, and execution
  // must agree with the kernel's durable final-argument checkpoint.
  return canonical({ parent: parent.id, conversation, original });
}
