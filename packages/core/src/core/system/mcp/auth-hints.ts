import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { canonical } from "@promi/runtime";

export const MCP_AUTH_HINT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface AuthHintEntry {
  readonly digest: string;
  readonly url: string;
  readonly status: "needs-auth";
  readonly observedAt: number;
}

interface AuthHintFile {
  version: 1;
  hints: Record<string, AuthHintEntry>;
}

export function mcpDefinitionDigest(definition: unknown): string {
  return createHash("sha256").update(canonical(definition as never)).digest("hex");
}

/**
 * Persistent cache of MCP servers previously observed to require OAuth sign-in.
 * Only skips redundant unauthenticated network probes when the server definition,
 * resolved URL, and local "not_authenticated" status all match within the TTL.
 * Explicit per-server reloads bypass the cache and refresh it.
 */
export class McpAuthHintCache {
  private readonly hints = new Map<string, AuthHintEntry>();

  constructor(
    private readonly file: string | undefined,
    private readonly ttlMs = MCP_AUTH_HINT_TTL_MS,
  ) {
    if (this.file) this.load();
  }

  private load(): void {
    if (!this.file) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<AuthHintFile>;
      if (raw?.version !== 1 || !raw.hints || typeof raw.hints !== "object" || Array.isArray(raw.hints)) return;
      for (const [server, entry] of Object.entries(raw.hints)) {
        if (
          entry &&
          typeof entry === "object" &&
          typeof entry.digest === "string" &&
          typeof entry.url === "string" &&
          entry.status === "needs-auth" &&
          typeof entry.observedAt === "number" &&
          Number.isFinite(entry.observedAt)
        ) {
          this.hints.set(server, {
            digest: entry.digest,
            url: entry.url,
            status: "needs-auth",
            observedAt: entry.observedAt,
          });
        }
      }
    } catch {
      /* Missing or unreadable cache starts empty. */
    }
  }

  hasNeedsAuth(server: string, digest: string, url: string, now = Date.now()): boolean {
    const entry = this.hints.get(server);
    if (!entry) return false;
    if (entry.digest !== digest || entry.url !== url) return false;
    if (now - entry.observedAt > this.ttlMs) return false;
    return true;
  }

  recordNeedsAuth(server: string, digest: string, url: string, now = Date.now()): void {
    const current = this.hints.get(server);
    if (current && current.digest === digest && current.url === url && now - current.observedAt < 60_000) return;
    this.hints.set(server, { digest, url, status: "needs-auth", observedAt: now });
    this.save();
  }

  clear(server: string): void {
    if (!this.hints.delete(server)) return;
    this.save();
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const payload: AuthHintFile = { version: 1, hints: Object.fromEntries(this.hints) };
      const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, this.file);
    } catch {
      /* Cache writes are best-effort; never fail a connection flow. */
    }
  }
}
