// FILE ONLY / UNRUN. Actual SQLite, native factory/root/policy and broker/bridge.
import { afterEach } from "vitest";
import type { AppInteraction } from "@promi/protocol";
import { Permissions, type PermissionReceipt } from "@promi/runtime";
import type { TaskId } from "@promi/runtime/native";
import { DurableConsentBridge } from "../src/core/security/durable-consent.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { bg, fixture } from "./native-permission-judge-owner.fixture.js";

export { bg, fixture };
export type Fixture = Awaited<ReturnType<typeof fixture>>;
const bridges = new Set<DurableConsentBridge>();
afterEach(() => { for (const bridge of bridges) bridge.close(); bridges.clear(); });
export function bridgeFor(f: Fixture) {
  const interactions = new InteractionBroker(), diagnostics: string[] = [];
  // Resolve the actual current factory owner, never a Models-shaped substitute.
  const bridge = new DurableConsentBridge({ runtime: f.current.runtime, interactions,
    authorizeInteraction: async taskId => {
      try {
        const owner = [...f.factory].reverse().find(o => o.id === taskId && !o.signal.aborted);
        if (!owner) return false;
        const root = await f.current.roots.proveRoot(taskId, owner.conversation, owner.models, bg);
        root.assertCurrent();
        return root.principal.interactive && !root.principal.unattended;
      } catch { return false; }
    }, diagnostic: message => diagnostics.push(message),
  });
  bridges.add(bridge);
  return { bridge, interactions, diagnostics, close() { bridge.close(); bridges.delete(bridge); } };
}
export function dialog(broker: InteractionBroker, predicate: (i: Extract<AppInteraction, { kind: "confirm" }>) => boolean = () => true): Promise<Extract<AppInteraction, { kind: "confirm" }>> {
  return new Promise(resolve => {
    let detach = () => {};
    const check = () => {
      const found = broker.snapshot().find(i => i.kind === "confirm" && predicate(i));
      if (found?.kind === "confirm") { detach(); resolve(found); }
    };
    detach = broker.subscribe(check); check();
  });
}
export async function receipt(f: Fixture, id: string): Promise<PermissionReceipt> {
  const found = (await f.current.runtime.engine.snapshot(Permissions, f.conversation.id, bg))?.items.find(i => i.id === id);
  if (!found) throw new Error(`Native receipt missing: ${id}`);
  return found;
}
export function answer(broker: InteractionBroker, id: string, confirmed: boolean) {
  // Simulated human at the actual broker DATA boundary, NOT product authentication evidence.
  broker.respond({ interactionId: id, kind: "confirm", confirmed });
}
export async function settled(f: Fixture, id: TaskId) {
  return f.current.runtime.engine.waitForTask(id, bg);
}
/** Assert accepted payload at its actual native home, never the ToolTask kind marker. */
export async function acceptedModelToolMessages(f: Fixture, id: TaskId) {
  const record = await f.current.runtime.engine.getTask(id, bg);
  if (!record || record.kind !== "pi.tool" || record.owner === undefined) throw new Error("Actual owned native ToolTask missing");
  await settled(f, record.owner);
  const conversation = await f.current.runtime.engine.conversation(record.conversationId, bg);
  if (!conversation) throw new Error("Actual native conversation missing");
  const page = await conversation.entries({ order: "ascending" }, 100, undefined, bg);
  const callId = f.lastPolicy().call.id;
  return page.items.flatMap(entry => entry.model ?? []).filter(message => message.role === "toolResult" && message.toolCallId === callId);
}
