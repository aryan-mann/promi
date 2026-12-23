/** Shared scratch-only real filesystem mutations; no fabricated stamps/assertions. */
import fs from "node:fs";
export const verifierDrifts = ["delete", "replace", "same-byte-aba", "mode", "hardlink", "symlink"] as const;
export type VerifierDrift = typeof verifierDrifts[number];
export function driftVerifier(path: string, kind: VerifierDrift): void {
  const bytes = fs.readFileSync(path);
  if (kind === "delete") fs.unlinkSync(path);
  if (kind === "replace" || kind === "same-byte-aba") {
    const text = kind === "replace" ? JSON.stringify({ version: 1, salt: "fedcba0987654321fedcba0987654321", hash: "a".repeat(64) }) : bytes;
    fs.writeFileSync(path + ".synthetic-new", text, { mode: 0o600 }); fs.renameSync(path + ".synthetic-new", path);
  }
  if (kind === "mode") fs.chmodSync(path, 0o644);
  if (kind === "hardlink") fs.linkSync(path, path + ".synthetic-link");
  if (kind === "symlink") { fs.renameSync(path, path + ".synthetic-real"); fs.symlinkSync(path + ".synthetic-real", path); }
}
