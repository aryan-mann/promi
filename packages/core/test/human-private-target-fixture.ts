/** Synthetic scratch DATA only, shared source/compiled-entry test setup. ALL UNRUN. */
import fs from "node:fs";
import { scryptSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { humanPrivatePaths } from "../src/core/vault/human-private-paths.js";
import { claimNativeProfile } from "../src/core/prompts/profile.js";
import { acquireNativeVaultConversionStage } from "../src/core/vault/stage-owner.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { WorkerVaultCodec } from "../src/core/vault/codec.js";
export const TARGET_HOST_PASSWORD = "synthetic-target-host-password";
export const TARGET_SOURCE_PASSWORD = "synthetic-target-source-password";
export const TARGET_DEST_PASSWORD = "synthetic-target-destination-password";
export async function targetFixture() {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "human-private-target-")));
  const home = join(base, "home"), requested = join(base, "requested"), defaultRoot = join(home, ".promi");
  const protectedRoots = [join(base, "source"), join(base, "control")];
  for (const dir of [home, ...protectedRoots]) fs.mkdirSync(dir, { mode: 0o700 });
  const salt = "1234567890abcdef1234567890abcdef";
  const hash = scryptSync(TARGET_HOST_PASSWORD, Buffer.from(salt, "hex"), 32,
    { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex");
  for (const root of [requested, defaultRoot]) {
    const paths = humanPrivatePaths(root, home), lock = claimNativeProfile(paths);
    fs.mkdirSync(paths.agentDir, { mode: 0o700 });
    const archive = join(root, "private-legacy-archive", "profile");
    fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
    const source = new CredentialVault({ path: join(archive, "credentials.age.json"),
      codec: new WorkerVaultCodec(new URL("./fixtures/vault-age-worker.mjs", import.meta.url)) });
    try { await source.setup(TARGET_SOURCE_PASSWORD); } finally { source.close(); lock.release(); }
    fs.writeFileSync(join(root, "password-verifier.json"), JSON.stringify({ version: 1, salt, hash }), { mode: 0o600 });
    fs.writeFileSync(paths.configFile, '{"version":4,"configs":{}}\n', { mode: 0o600 });
    fs.writeFileSync(join(archive, "config.json"), '{"version":4,"configs":{}}\n', { mode: 0o600 });
    // Prove both fixtures are otherwise eligible through the ACTUAL factory.
    const stage = acquireNativeVaultConversionStage(paths, false, root); stage.close();
  }
  return { base, home, requested, defaultRoot, protectedRoots,
    paths: humanPrivatePaths(requested, home),
    dispose() { fs.rmSync(base, { recursive: true, force: true }); } };
}
