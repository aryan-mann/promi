import { randomUUID } from "node:crypto";
import { actionCardSchema, type ActionCard, type McpSignInRequest, type McpSignInResult } from "@promi/protocol";
import { isUnattended } from "../security/unattended.js";

export type ActionCardOutcome = "completed" | "cancelled" | "expired" | "failed" | "interrupted";
export type ActionCardOffer = Pick<ActionCard, "sessionId" | "title" | "description" | "buttonLabel"> & {
  /** Revokes this offer when its exact host/source owner is retired. */
  signal?: AbortSignal;
  /** An existing private input owner, not a plugin-defined input form. */
  signIn?: { server: string; request(input: McpSignInRequest): Promise<McpSignInResult> };
  /** Synchronous final authority check, not a model/tool approval substitute. */
  assertCurrent(): void;
  /** Host-owned work, or a wait for its exact outcome. No raw result enters the card. */
  run(signal: AbortSignal): Promise<"completed" | "cancelled">;
};

type ActiveCard = {
  card: ActionCard;
  offer: ActionCardOffer;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  revoke: () => void;
  resolve: (outcome: ActionCardOutcome) => void;
};

/** The current process owns click admission. A restart drops pending offers, never replays them. */
export class ActionCards {
  private readonly cards = new Map<string, ActiveCard>();
  private closed = false;
  constructor(private readonly changed: () => void, private readonly ttlMs = 15 * 60_000) {}

  snapshot(): ActionCard[] { return [...this.cards.values()].map(({ card }) => ({ ...card, ...(card.signIn ? { signIn: { ...card.signIn } } : {}) })); }
  has(id: string): boolean { return this.cards.has(id); }

  offer(offer: ActionCardOffer): { id: string; completed: Promise<ActionCardOutcome> } {
    if (this.closed || isUnattended()) throw new Error("Action cards are unavailable here");
    if (this.cards.size >= 128 || this.snapshot().filter(card => card.sessionId === offer.sessionId).length >= 8)
      throw new Error("Too many pending action cards");
    offer.signal?.throwIfAborted(); offer.assertCurrent();
    const { sessionId, title, description, buttonLabel } = offer;
    const id = randomUUID();
    const card = actionCardSchema.parse({ id, kind: "action_card", sessionId, title, description, buttonLabel, state: "ready",
      ...(offer.signIn ? { signIn: { server: offer.signIn.server } } : {}) });
    const controller = new AbortController();
    let resolve!: (outcome: ActionCardOutcome) => void;
    const completed = new Promise<ActionCardOutcome>(accept => { resolve = accept; });
    const revoke = () => this.revoke(id, "cancelled");
    const timer = setTimeout(() => this.revoke(id, "expired"), this.ttlMs);
    timer.unref?.();
    this.cards.set(id, { card, offer: { ...offer, ...(offer.signIn ? { signIn: { ...offer.signIn } } : {}) }, controller, timer, revoke, resolve });
    offer.signal?.addEventListener("abort", revoke, { once: true });
    this.changed();
    return { id, completed };
  }

  start(id: string): void { this.startCard(id, false); }

  async updateSignIn(id: string, server: string, input: McpSignInRequest): Promise<McpSignInResult> {
    const active = this.cards.get(id);
    if (!active?.offer.signIn || active.card.signIn?.server !== server) throw new Error("Sign-in card unavailable");
    active.offer.assertCurrent();
    if (active.card.state === "ready") {
      if (input.action !== "start") throw new Error("Sign-in card has not started");
      this.startCard(id, true);
    }
    // The start callback claims its exact private attempt before the request can consume it.
    await Promise.resolve();
    if (this.cards.get(id) !== active) throw new Error("Sign-in card unavailable");
    active.offer.assertCurrent();
    const result = await active.offer.signIn.request(input);
    if (result.status === "pending" && this.cards.get(id) !== active) throw new Error("Sign-in card unavailable");
    return result;
  }

  private startCard(id: string, privateSignIn: boolean): void {
    const active = this.cards.get(id);
    if (!active || active.card.state !== "ready" || !!active.offer.signIn !== privateSignIn) throw new Error("This action is no longer available to start");
    try { active.offer.signal?.throwIfAborted(); active.offer.assertCurrent(); }
    catch { this.revoke(id, "cancelled"); throw new Error("This action is no longer available to start"); }
    // Synchronous claim before yielding: duplicate clicks cannot dispatch again.
    active.card = { ...active.card, state: "running" };
    this.changed();
    void Promise.resolve().then(async () => {
      if (this.cards.get(id) !== active) return;
      active.controller.signal.throwIfAborted(); active.offer.assertCurrent();
      const status = await active.offer.run(active.controller.signal);
      if (this.cards.get(id) !== active) return;
      active.offer.assertCurrent();
      this.finish(id, status === "completed" || status === "cancelled" ? status : "failed");
    }).catch(() => {
      // Callback bodies may contain URLs and private data. Outcomes are fixed, never raw errors.
      if (this.cards.get(id) === active) this.finish(id, "failed");
    });
  }

  cancel(id: string): void { this.revoke(id, "cancelled"); }
  cancelChat(sessionId: string): void {
    for (const [id, active] of this.cards) if (active.card.sessionId === sessionId) this.cancel(id);
  }
  close(): void {
    this.closed = true;
    for (const id of this.cards.keys()) this.cancel(id);
  }

  private revoke(id: string, outcome: "cancelled" | "expired"): void {
    const active = this.cards.get(id);
    if (!active) return;
    // Once dispatched, local cancellation isn't proof that an external effect didn't happen.
    this.finish(id, active.card.state === "running" ? "interrupted" : outcome);
    active.controller.abort();
  }
  private finish(id: string, outcome: ActionCardOutcome): void {
    const active = this.cards.get(id);
    if (!active) return;
    this.cards.delete(id);
    clearTimeout(active.timer);
    active.offer.signal?.removeEventListener("abort", active.revoke);
    active.resolve(outcome);
    this.changed();
  }
}
