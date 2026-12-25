import { randomUUID } from "node:crypto";
import { mcpSignInResultSchema, type McpSignInRequest, type McpSignInResult } from "@promi/protocol";
import type { NativeSourceGuard } from "../../vault/private-authority.js";
import type { AuthHooks } from "./adapter.js";

export class NativeMcpSignIn {
  private active?: ReturnType<NativeMcpSignIn["begin"]>;
  private failed = false;

  constructor(private readonly guard: NativeSourceGuard,
    private readonly authenticate: (hooks: AuthHooks) => Promise<void>,
    private readonly reconnect: (signal: AbortSignal) => Promise<void>, private readonly changed: () => void) {}

  status(): "available" | "pending" | "failed" { return this.active ? "pending" : this.failed ? "failed" : "available"; }

  get signal() { return this.guard.signal; }

  claimCard(scope: string, signal: AbortSignal) {
    this.guard.assertCurrent(); signal.throwIfAborted();
    if (this.active) throw new Error("Sign-in is already in progress");
    const attempt = this.active = this.begin(scope, signal);
    this.changed();
    return attempt.done.then(() => "completed" as const, error => {
      if (attempt.controller.signal.aborted) return "cancelled" as const;
      throw error;
    });
  }

  async update(input: McpSignInRequest, scope?: string): Promise<McpSignInResult> {
    this.guard.assertCurrent();
    if ((this.active && this.active.scope !== scope) || (scope && !this.active)) throw new Error("Sign-in belongs to another request or expired");
    if (input.action === "start") {
      if (!this.active) {
        this.active = this.begin();
        this.changed();
      }
      return this.active.ready;
    }
    const attempt = this.active;
    if (!attempt || attempt.id !== input.id) throw new Error("Sign-in expired.");
    if (input.action === "cancel") {
      attempt.controller.abort();
      await attempt.done.catch(() => {});
    } else {
      const link = await attempt.ready;
      if (link.status !== "pending") throw new Error("Sign-in finished.");
      const params = new URL(link.authorizationUrl).searchParams;
      const redirect = new URL(params.get("redirect_uri") ?? "");
      const pasted = new URL(input.redirectUrl);
      const state = params.get("state");
      if (pasted.origin !== redirect.origin || pasted.pathname !== redirect.pathname || pasted.username || pasted.password ||
          pasted.hash || !state || pasted.searchParams.getAll("state").length !== 1 || pasted.searchParams.get("state") !== state ||
          pasted.searchParams.getAll("code").length !== 1 || !pasted.searchParams.get("code") || pasted.searchParams.has("error")) {
        throw new Error("Invalid sign-in redirect.");
      }
      for (const [key, value] of redirect.searchParams) if (!pasted.searchParams.getAll(key).includes(value)) throw new Error("Invalid sign-in redirect.");
      this.guard.assertCurrent();
      attempt.submit(pasted.href);
      await attempt.done;
    }
    return { status: "finished" };
  }

  private begin(scope?: string, ownerSignal?: AbortSignal) {
    const id = randomUUID(), controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.guard.signal, ...(ownerSignal ? [ownerSignal] : [])]);
    let submit!: (value: string | undefined) => void;
    const manual = new Promise<string | undefined>(resolve => { submit = resolve; });
    let reveal!: (value: McpSignInResult) => void, fail!: (error: Error) => void;
    const ready = new Promise<McpSignInResult>((resolve, reject) => { reveal = resolve; fail = reject; });
    this.failed = false;
    const done = Promise.resolve().then(async () => {
      this.guard.assertCurrent();
      await this.authenticate({ signal,
        onAuthorizationUrl: authorizationUrl => {
          this.guard.assertCurrent();
          reveal(mcpSignInResultSchema.parse({ status: "pending", id, authorizationUrl }));
        },
        openAuthorizationUrl: () => {}, // The person opens the link on their own device.
        onAuthorizationInput: () => manual,
      });
      signal.throwIfAborted();
      this.guard.assertCurrent();
      await this.reconnect(signal);
      signal.throwIfAborted();
      reveal({ status: "finished" });
    }).catch(() => {
      this.failed = !signal.aborted;
      const error = new Error("Service sign-in could not be completed.");
      fail(error);
      throw error;
    }).finally(() => {
      submit(undefined);
      if (this.active?.id === id) this.active = undefined;
      this.changed();
    });
    // A loopback callback can finish the operation after the start request returned its link.
    void done.catch(() => {});
    void ready.catch(() => {});
    return { id, scope, controller, ready, done, submit };
  }
}
