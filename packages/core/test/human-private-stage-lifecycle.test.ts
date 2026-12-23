/** SOURCE ONLY / ALL UNRUN. Small genuine-factory lifecycle cases without crypto doubles. */
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { scryptSync } from "node:crypto";
import { humanPrivatePaths } from "../src/core/vault/human-private-paths.js";
import { claimNativeProfile } from "../src/core/prompts/profile.js";
import { acquireNativeVaultConversionStage } from "../src/core/vault/stage-owner.js";
import { VAULT_CONVERSION_FENCE } from "../src/core/chats/admission.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { WorkerVaultCodec } from "../src/core/vault/codec.js";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });
async function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "human-private-owner-")));
  cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = join(base, "home"), root = join(base, "profile");
  fs.mkdirSync(home, { mode: 0o700 }); fs.mkdirSync(root, { mode: 0o700 });
  const paths = humanPrivatePaths(root, home);
  const lock = claimNativeProfile(paths);
  fs.mkdirSync(paths.agentDir, { mode: 0o700 });
  const archive = join(paths.root, "private-legacy-archive", "profile");
  fs.mkdirSync(archive, { mode: 0o700, recursive: true });
  const source = join(archive, "credentials.age.json");
  const old = new CredentialVault({ path: source,
    codec: new WorkerVaultCodec(new URL("./fixtures/vault-age-worker.mjs", import.meta.url)) });
  try { await old.setup("synthetic-archive-only-password"); } finally { old.close(); lock.release(); }
  const salt = "1234567890abcdef1234567890abcdef";
  const hash = scryptSync("synthetic-host-password", Buffer.from(salt, "hex"), 32,
    { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex");
  fs.writeFileSync(join(root, "password-verifier.json"), JSON.stringify({ version: 1, salt, hash }), { mode: 0o600 });
  return { paths, source };
}
it("review hashes are minted from exact actual-owner bytes; pre-attempt cancellation releases without a fence", async () => {
  const f = await fixture(), owned = acquireNativeVaultConversionStage(f.paths, false, f.paths.root);
  const review = owned.reviewSnapshot();
  expect(review.profile).toBe(f.paths.root); expect(review.source).toBe(f.source);
  expect(review.snapshot[f.source]).toMatch(/^[0-9a-f]{64}$/u);
  owned.cancel(); expect(() => owned.reviewSnapshot()).toThrow(); owned.close();
  expect(fs.existsSync(join(f.paths.root, VAULT_CONVERSION_FENCE))).toBe(false);
  const ordinary = claimNativeProfile(f.paths); ordinary.release();
}, 300_000);
it("explicit recovery is not a default claim bypass: absent fence and invalid fixed tuples release the genuine claim", async () => {
  const f = await fixture();
  expect(() => acquireNativeVaultConversionStage(f.paths, true, f.paths.root)).toThrow();
  expect(fs.existsSync(f.paths.coreLockDir)).toBe(false);
  fs.unlinkSync(f.source);
  expect(() => acquireNativeVaultConversionStage(f.paths, false, f.paths.root)).toThrow();
  expect(fs.existsSync(f.paths.coreLockDir)).toBe(false);
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(fs.existsSync(join(f.paths.root, VAULT_CONVERSION_FENCE))).toBe(false);
}, 300_000);
