/** Host-private, source-only observations. No fetch, Models, values or grant methods.
 * Implementations are minted only by the actual Vault/slot/plugin source owners.
 * assertFresh may refresh the separate source store; assertCurrent never enters Harness.
 */
export interface PrivateSourceProof {
  readonly signal: AbortSignal;
  assertCurrent(): void;
  assertFresh(): Promise<void>;
  dispose(): void;
}
export interface NativePrivatePublication extends PrivateSourceProof {}
const denied = () => new Error("Original private publication source unavailable or revoked");

/** Internal collector, NOT an issuer. NativePrivateAuthority exposes only view after exact
 * Models authentication. Only same-acquire operations registered by PrivateCredentialSlots
 * can supply entries. Bounded by active sources; never keeps operations or opening promises. */
export class PrivatePublicationCollector {
  #proofs = new Map<PrivateSourceProof, () => void>();
  #controller = new AbortController();
  #pending = 0;
  #sealed = false;
  #version = 0;
  readonly view: NativePrivatePublication;
  constructor() {
    this.view = Object.freeze({ signal: this.#controller.signal,
      assertCurrent: () => this.assertCurrent(),
      assertFresh: () => this.assertFresh(), dispose: () => this.dispose() });
  }
  begin(): void {
    if (this.#sealed || this.#controller.signal.aborted || this.#proofs.size + this.#pending >= 64) {
      this.dispose(); throw denied();
    }
    this.#pending++; this.#version++;
  }
  accept(proof: PrivateSourceProof): void {
    try {
      if (this.#sealed || this.#controller.signal.aborted || this.#pending === 0) throw denied();
      proof.assertCurrent();
      const revoke = () => this.dispose();
      this.#proofs.set(proof, revoke);
      proof.signal.addEventListener("abort", revoke, { once: true });
      if (proof.signal.aborted) throw denied();
      this.#pending--; this.#version++;
    } catch { proof.dispose(); this.dispose(); throw denied(); }
  }
  seal(): void {
    this.#sealed = true;
    if (this.#pending) this.dispose();
  }
  private assertCurrent(): void {
    try {
      if (!this.#sealed || this.#pending || this.#controller.signal.aborted) throw denied();
      for (const proof of this.#proofs.keys()) proof.assertCurrent();
    } catch { this.dispose(); throw denied(); }
  }
  private async assertFresh(): Promise<void> {
    try {
      this.assertCurrent();
      const version = this.#version;
      for (const proof of this.#proofs.keys()) { await proof.assertFresh(); this.assertCurrent(); }
      if (version !== this.#version) throw denied();
    } catch { this.dispose(); throw denied(); }
  }
  dispose(): void {
    if (this.#controller.signal.aborted) return;
    this.#controller.abort();
    const proofs = [...this.#proofs]; this.#proofs.clear();
    for (const [proof, revoke] of proofs) {
      proof.signal.removeEventListener("abort", revoke);
      try { proof.dispose(); } catch { /* Release every watcher. */ }
    }
  }
}
