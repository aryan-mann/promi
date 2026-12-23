import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CredentialVault, type VaultKeyWriteOptions } from "../src/core/vault/store.js";
import { WorkerVaultCodec } from "../src/core/vault/codec.js";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}
// Real worker/age encryption and private-file writer. Only the source guard is an
// explicitly isolated unit boundary; this is not native caller-owner certification.
class GatedRealCodec extends WorkerVaultCodec {
  afterSeal?: () => Promise<void>;
  override async sealWithIdentity(identity: string, text: string) {
    const ciphertext = await super.sealWithIdentity(identity, text);
    await this.afterSeal?.();
    return ciphertext;
  }
}

it.each(["create", "replace"] as const)("fences %s after awaited real encryption and pins the original private save guard", async operation => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "promi-vault-save-scope-"));
  const file = join(directory, "vault.json"), codec = new GatedRealCodec();
  const vault = new CredentialVault({ path: file, codec });
  const password = randomBytes(32).toString("hex");
  const entered = gate(), release = gate();
  let current = true;
  const options: VaultKeyWriteOptions = { assertCurrent() { if (!current) throw new Error("Source revoked"); } };
  try {
    await vault.setup(password);
    const seed = await vault.create({ key: "existing.fixture", value: randomBytes(32).toString("hex"), expectedRevision: (await vault.status()).revision });
    const before = await readFile(file);
    codec.afterSeal = async () => { entered.resolve(); await release.promise; };
    const value = randomBytes(32).toString("hex"), expectedRevision = (await vault.status()).revision;
    const pending = operation === "create"
      ? vault.create({ key: "new.fixture", value, expectedRevision }, options)
      : vault.replace(seed.id, { value, expectedRevision }, options);
    const rejection = expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    await entered.promise;
    current = false;
    options.assertCurrent = () => {}; // Cannot replace the captured original guard after admission.
    release.resolve();
    await rejection;
    expect(await readFile(file)).toEqual(before);
    expect((await readFile(file)).includes(Buffer.from(value))).toBe(false);
  } finally {
    release.resolve(); vault.close(); await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
