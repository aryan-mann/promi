/** Mandatory native profile admission. The primary marker remains at its original fixed path. */
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseVaultEnvelope } from "../vault/envelope.js";

export const NATIVE_V1_IDENTITY = '{"format":"promi-native-sqlite","version":1}\n';
export const VAULT_CONVERSION_FENCE = "native-vault-conversion.pending";
const refusal = () => new Error("Native profile identity is invalid or conversion incomplete; no store was opened");
const missing = (e: unknown) => typeof e === "object" && e !== null && "code" in e && e.code === "ENOENT";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export function nativeV2Identity(vaultId: string): string {
  if (!uuid.test(vaultId)) throw refusal();
  return JSON.stringify({ format: "promi-native-sqlite", version: 2, vaultId }) + "\n";
}
/** Descriptor + path identity and ctime catch replacement, including byte-identical ABA.
 * Not isolation against an actively malicious same-UID writer. */
export function nativeAdmissionLeaf(path: string, limit: number): { text: string; stamp: string } | undefined {
  if (!process.getuid || !isAbsolute(path) || resolve(path) !== path) throw refusal();
  for (let p = dirname(path);; p = dirname(p)) {
    const s = lstatSync(p);
    if (!s.isDirectory() || s.isSymbolicLink() || realpathSync(p) !== p) throw refusal();
    if (p === dirname(path) && (s.uid !== process.getuid() || (s.mode & 0o077) !== 0)) throw refusal();
    if (dirname(p) === p) break;
  }
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (e) { if (missing(e)) return undefined; throw refusal(); }
  try {
    const before = fstatSync(fd, { bigint: true });
    const stamp = (s: typeof before) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
    if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid()) || (before.mode & 0o077n) !== 0n || before.size > BigInt(limit)) throw refusal();
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let n = 0;
    while (n < bytes.length) { const count = readSync(fd, bytes, n, bytes.length - n, n); if (!count) break; n += count; }
    const after = fstatSync(fd, { bigint: true }), leaf = lstatSync(path, { bigint: true });
    if (n !== Number(before.size) || leaf.isSymbolicLink() || stamp(before) !== stamp(after) || stamp(after) !== stamp(leaf)) throw refusal();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, n));
    return { text, stamp: stamp(after) + ":" + text };
  } catch { throw refusal(); } finally { closeSync(fd); }
}
function fence(root: string, name: string): void {
  try { lstatSync(join(root, name)); } catch (e) { if (missing(e)) return; throw refusal(); }
  throw refusal();
}
export interface NativeAdmission { version: 1 | 2; vaultId?: string; stamp: string }
export function readNativeAdmission(root: string, offlineCopy = false): NativeAdmission {
  // Only the dedicated genuine offline model-storage factory selects this branch.
  // It still requires the exact fresh-v1 primary marker and an unchanged private fence.
  const offline = offlineCopy ? nativeAdmissionLeaf(join(root, "offline-migration.pending"), 4096) : undefined;
  if (offlineCopy && !offline?.text) throw refusal();
  if (!offlineCopy) fence(root, "offline-migration.pending");
  fence(root, VAULT_CONVERSION_FENCE);
  const leaf = nativeAdmissionLeaf(join(root, "native-profile.v1.json"), 4096);
  if (!leaf) throw refusal();
  if (leaf.text === NATIVE_V1_IDENTITY) return { version: 1, stamp: leaf.stamp + (offline ? ":offline:" + offline.stamp : "") };
  if (offlineCopy) throw refusal();
  let value: unknown;
  try { value = JSON.parse(leaf.text); } catch { throw refusal(); }
  if (typeof value !== "object" || value === null || !("vaultId" in value) || typeof value.vaultId !== "string"
    || leaf.text !== nativeV2Identity(value.vaultId)) throw refusal();
  // Canonical comparison requires format/version/required vaultId and rejects all extra fields.
  const vault = nativeAdmissionLeaf(join(root, "credentials.age.json"), 16 * 1024 * 1024);
  if (!vault || parseVaultEnvelope(vault.text).vaultId !== value.vaultId) throw refusal();
  return { version: 2, vaultId: value.vaultId, stamp: leaf.stamp };
}
