import { vaultKeySchema, vaultReference, type VaultEntryMetadata } from "@promi/protocol";
import type { InteractionBroker } from "../state/interaction-broker.js";
import type { CredentialVault } from "./store.js";

export const VAULT_REQUEST_TOOL = "vault_request";

interface PendingVaultInput {
  key: string;
  operation: "save" | "replace";
  controller: AbortController;
  signal: AbortSignal;
  saving: boolean;
  receipt?: VaultEntryMetadata;
  scope?: { revalidate(): Promise<void>; assertCurrent(): void };
}

/** Raw form submissions belong to the host owner, not a model-facing tool input or result. */
export class VaultRequests {
  private readonly pending = new Map<string, PendingVaultInput>();
  constructor(private readonly vault: CredentialVault, private readonly interactions: InteractionBroker) {}

  async request(sessionId: string, input: { key: string; operation: "save" | "replace"; purpose?: string }, signal?: AbortSignal, scope?: { revalidate(): Promise<void>; assertCurrent(): void }): Promise<{ status: "cancelled" } | { status: "saved"; reference: string }> {
    const key = vaultKeySchema.parse(input.key);
    const controller = new AbortController();
    const ownedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const ticket = this.interactions.requestWithId({
      kind: "vault_input", sessionId, key, operation: input.operation,
      title: input.operation === "replace" ? "Replace a vault key" : "Save a vault key",
      ...(input.purpose ? { purpose: input.purpose } : {}),
    }, ownedSignal);
    const pending: PendingVaultInput = { key, operation: input.operation, controller, signal: ownedSignal, saving: false, scope };
    this.pending.set(ticket.id, pending);
    try {
      const result = await ticket.completed;
      if (result.status === "cancelled") return { status: "cancelled" as const };
      // Forging a generic interaction response cannot claim a private save occurred.
      if (!pending.receipt || result.reference !== vaultReference(pending.receipt.key)) throw new Error("No vault key was saved.");
      return { status: "saved" as const, reference: result.reference };
    } finally {
      this.pending.delete(ticket.id);
      controller.abort();
    }
  }

  async submit(id: string, input: { value: string; expectedRevision: number }): Promise<VaultEntryMetadata> {
    const pending = this.pending.get(id);
    if (!pending || pending.signal.aborted || pending.saving) throw new Error("This private request is no longer waiting.");
    pending.saving = true;
    try {
      await pending.scope?.revalidate(); pending.scope?.assertCurrent();
      let entry: VaultEntryMetadata;
      if (pending.operation === "replace") {
        const existing = (await this.vault.list()).entries.find((item) => item.key === pending.key);
        if (!existing) throw new Error("That vault key no longer exists.");
        entry = await this.vault.replace(existing.id, input, { signal: pending.signal, assertCurrent: pending.scope?.assertCurrent });
      } else {
        entry = await this.vault.create({ key: pending.key, ...input }, { signal: pending.signal, assertCurrent: pending.scope?.assertCurrent });
      }
      pending.receipt = entry;
      // A Stop/cancel cannot undo an already committed save; return its metadata only.
      if (this.pending.get(id) === pending && !pending.signal.aborted) {
        this.interactions.respond({ kind: "vault_input", interactionId: id, status: "saved", reference: vaultReference(entry.key) });
      }
      return entry;
    } finally { pending.saving = false; }
  }

  close(): void {
    for (const pending of this.pending.values()) pending.controller.abort();
    this.pending.clear();
  }
}
