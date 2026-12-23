import { Worker } from "node:worker_threads";
import { z } from "zod";

import { VaultError } from "./errors.js";

/** Injection is solely for isolated tests. Production uses WorkerVaultCodec. */
export interface VaultCodec {
  generateIdentity(): Promise<string>;
  sealWithIdentity(identity: string, text: string): Promise<string>;
  openWithIdentity(identity: string, text: string): Promise<string>;
  sealWithPassword(password: string, text: string): Promise<string>;
  openWithPassword(password: string, text: string): Promise<string>;
  validateHardwareCapsule(text: string): Promise<void>;
  close(): void;
}

type Request =
  | { op: "generate" }
  | { op: "sealIdentity" | "openIdentity"; identity: string; text: string }
  | { op: "sealPassword" | "openPassword"; password: string; text: string }
  | { op: "hardware"; text: string };

const replySchema = z.discriminatedUnion("ok", [
  z.object({ id: z.number().int().positive(), ok: z.literal(true), value: z.string().max(16 * 1024 * 1024) }).strict(),
  z.object({ id: z.number().int().positive(), ok: z.literal(false) }).strict(),
]);

type Pending = { resolve: (value: string) => void; reject: (error: VaultError) => void; timer: NodeJS.Timeout };

// Keep the URL non-literal so library builds preserve its relative worker asset, rather than
// inlining it as a data URL whose relative helper import cannot resolve in Node.
const WORKER_FILE = "./crypto-worker.mjs";

/** All age operations (including scrypt) execute outside the chat event loop. */
export class WorkerVaultCodec implements VaultCodec {
  private worker: Worker | undefined;
  private readonly pending = new Map<number, Pending>();
  private serial = 0;
  private closed = false;

  // The URL override exists for real-age fixture workers, not a crypto replacement.
  constructor(private readonly workerUrl = new URL(WORKER_FILE, import.meta.url)) {}

  private start(): Worker {
    if (this.closed) throw new VaultError("CLOSED");
    if (!this.worker) {
      const worker = new Worker(this.workerUrl, { execArgv: [] });
      this.worker = worker;
      worker.on("message", (message: unknown) => {
        const parsed = replySchema.safeParse(message);
        if (!parsed.success) { this.fail(); return; }
        const pending = this.pending.get(parsed.data.id);
        if (!pending) { this.fail(); return; }
        clearTimeout(pending.timer);
        this.pending.delete(parsed.data.id);
        if (parsed.data.ok) pending.resolve(parsed.data.value);
        else pending.reject(new VaultError("CRYPTO"));
      });
      worker.on("error", () => this.fail());
      worker.on("exit", () => this.fail());
    }
    return this.worker;
  }

  private fail(): void {
    this.closed = true;
    const worker = this.worker;
    this.worker = undefined;
    if (worker) void worker.terminate().catch(() => undefined);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new VaultError("CRYPTO"));
    }
    this.pending.clear();
  }

  private run(request: Request): Promise<string> {
    if (this.closed) return Promise.reject(new VaultError("CLOSED"));
    if (this.pending.size >= 8) return Promise.reject(new VaultError("LIMIT_EXCEEDED"));
    return new Promise<string>((resolve, reject) => {
      try {
        const worker = this.start();
        const id = ++this.serial;
        const timer = setTimeout(() => this.fail(), 120_000);
        timer.unref();
        this.pending.set(id, { resolve, reject, timer });
        worker.postMessage({ id, request });
      } catch {
        this.fail();
        reject(new VaultError("CRYPTO"));
      }
    });
  }

  generateIdentity(): Promise<string> { return this.run({ op: "generate" }); }
  sealWithIdentity(identity: string, text: string): Promise<string> { return this.run({ op: "sealIdentity", identity, text }); }
  openWithIdentity(identity: string, text: string): Promise<string> { return this.run({ op: "openIdentity", identity, text }); }
  sealWithPassword(password: string, text: string): Promise<string> { return this.run({ op: "sealPassword", password, text }); }
  openWithPassword(password: string, text: string): Promise<string> { return this.run({ op: "openPassword", password, text }); }
  async validateHardwareCapsule(text: string): Promise<void> { await this.run({ op: "hardware", text }); }
  close(): void { this.fail(); }
}
