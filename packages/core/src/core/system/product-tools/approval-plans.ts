import type { InteractionBroker } from "../../state/interaction-broker.js";
import type { ProductCall, ProductConfirmation } from "./tool-contracts.js";

/** Host-local, single-use consent receipts. Neither JSON, approved:true, renderer result text,
 * nor an identical-looking confirmation can transfer approval to a different call/plan.
 * This is NOT execution authority: ProductCall's real owner must revalidate before/after waits.
 */
export class NativeProductApprovalPlans {
  private readonly receipts = new WeakMap<ProductConfirmation, ProductCall>();
  constructor(
    private readonly interactions: InteractionBroker,
    private readonly assertBound?: (call: ProductCall) => void,
  ) {}

  /** Keep the effect private. Even a failed or concurrent attempt must not replay it.
   * A null confirmation is an explicit host policy exemption, never a receipt. */
  prepare<T>(
    call: ProductCall,
    confirmation: ProductConfirmation | null,
    effect: (assertApproval?: () => void) => Promise<T>,
    beforeConsume?: () => void,
  ) {
    let started = false;
    return {
      execute: async <D>(current: ProductCall, declined: D): Promise<T | D> => {
        if (current !== call || started) throw new Error("Prepared operation is no longer owned by this call");
        started = true;
        if (confirmation !== null && !await this.confirm(call, confirmation)) return declined;
        try {
          // Recheck the original proof, never acquire a replacement after the wait.
          await call.revalidate();
          call.assertCurrent();
          this.assertBound?.(call);
          beforeConsume?.();
          if (confirmation !== null) this.consume(call, confirmation);
        } catch (error) {
          // A failed domain check must not strand a usable receipt.
          if (confirmation && this.receipts.get(confirmation) === call) this.receipts.delete(confirmation);
          throw error;
        }
        // No await between final admission and dispatch. Only a consumed receipt
        // supplies a guard for domains which may require approval again mid-effect.
        call.assertCurrent();
        return effect(confirmation === null ? undefined : () => call.assertCurrent());
      },
    };
  }

  async confirm(call: ProductCall, request: ProductConfirmation): Promise<boolean> {
    await call.revalidate(); call.assertCurrent();
    this.assertBound?.(call);
    const p = call.principal;
    if (!p.interactive || p.unattended || p.automation || p.role === "subagent") throw new Error("An interactive owning chat is required");
    const result = await this.interactions.request({ kind: "confirm", sessionId: p.chatId, ...request }, call.signal);
    await call.revalidate(); call.assertCurrent();
    if (result.status !== "submitted" || !result.confirmed) return false;
    this.receipts.set(request, call);
    return true;
  }
  consume(call: ProductCall, request: ProductConfirmation): void {
    call.assertCurrent();
    if (this.receipts.get(request) !== call) throw new Error("No host approval receipt for this exact plan");
    this.receipts.delete(request);
  }
}
