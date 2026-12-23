import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const approvalSchema = z.object({
  plugin: z.string().min(1).max(128),
  approvedAt: z.string().datetime(),
}).strict();
const storedSchema = z.object({ version: z.literal(1), approvals: z.array(approvalSchema).max(256) }).strict();
export type ComposerSendApproval = z.infer<typeof approvalSchema>;

/**
 * Plugins whose composer actions may send a message as the user. Only the host's own UI grants
 * this (once per plugin) and Settings → Plugins → Access revokes it; the model never sees it.
 */
export class ComposerSendAccess {
  constructor(private readonly file: string, private readonly now: () => number = Date.now) {}

  approvals(): ComposerSendApproval[] {
    if (!existsSync(this.file)) return [];
    // A corrupt or newer store fails closed and is never overwritten by recovery defaults.
    if (readFileSync(this.file).byteLength > 256 * 1024) throw new Error("Composer send approvals are too large");
    return storedSchema.parse(JSON.parse(readFileSync(this.file, "utf8"))).approvals;
  }

  allowed(plugin: string): boolean {
    try { return this.approvals().some((approval) => approval.plugin === plugin); }
    catch { return false; }
  }

  allow(plugin: string): void {
    const approvals = this.approvals().filter((approval) => approval.plugin !== plugin);
    this.write([...approvals, { plugin, approvedAt: new Date(this.now()).toISOString() }]);
  }

  revoke(plugin: string): void {
    this.write(this.approvals().filter((approval) => approval.plugin !== plugin));
  }

  private write(approvals: ComposerSendApproval[]): void {
    const document = storedSchema.parse({ version: 1, approvals });
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}
