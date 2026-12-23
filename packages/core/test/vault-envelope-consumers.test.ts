/** ALL UNRUN. Real filesystem/parser consumers, synthetic opaque capsule DATA.
 * Status/admission never decrypt or start the lazy default worker. Not crypto evidence. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CredentialVault, parseVaultEnvelope as storeParser } from "../src/core/vault/store.js";
import { parseVaultEnvelope } from "../src/core/vault/envelope.js";
import { nativeV2Identity, readNativeAdmission } from "../src/core/chats/admission.js";
import { originalVaultEnvelope } from "./fixtures/original-vault-envelope.js";

const base = { version: 1, vaultId: "12345678-abcd-4abc-8abc-123456789abc", revision: 0, epoch: 0,
  keyCapsule: "synthetic", dataCapsule: "synthetic" };

it("store's existing export is the maintained full parser, not an independent adapter", () => {
  expect(storeParser).toBe(parseVaultEnvelope);
});

it("actual store status and mandatory-v2 admission reject malformed envelopes, not merely wrong IDs", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vault-envelope-consumers-")));
  const file = join(root, "credentials.age.json"), marker = join(root, "native-profile.v1.json");
  try {
    writeFileSync(marker, nativeV2Identity(base.vaultId), { mode: 0o600 });
    for (const value of [base, { ...base, hardwareCapsule: "synthetic" },
      { ...base, extra: true }, { ...base, revision: -1 }, { ...base, epoch: 0.5 },
      { ...base, revision: Number.MAX_SAFE_INTEGER }, { ...base, version: 2 },
      { ...base, keyCapsule: "" }, { ...base, dataCapsule: "" }, { ...base, hardwareCapsule: null },
      { ...base, keyCapsule: "x".repeat(16385) }, { ...base, hardwareCapsule: "x".repeat(16385) },
      { ...base, dataCapsule: "x".repeat(12 * 1024 * 1024 + 1) }]) {
      const text = JSON.stringify(value);
      writeFileSync(file, text, { mode: 0o600 });
      const vault = new CredentialVault({ path: file }); // Actual default lazy codec, not a double.
      try {
        let accepted = true;
        try { originalVaultEnvelope(text); } catch { accepted = false; }
        if (accepted) {
          expect(await vault.status()).toMatchObject({ state: "locked", vaultId: base.vaultId });
          expect(readNativeAdmission(root)).toMatchObject({ version: 2, vaultId: base.vaultId });
        } else {
          await expect(vault.status()).rejects.toMatchObject({ code: value.version === 2 ? "UNSUPPORTED_VERSION" : "CORRUPT" });
          expect(() => readNativeAdmission(root)).toThrow();
        }
      } finally { vault.close(); }
    }
    // Schema acceptance is necessary, not sufficient: primary v2's exact bound ID remains mandatory.
    writeFileSync(file, JSON.stringify({ ...base, vaultId: "87654321-abcd-4abc-8abc-123456789abc" }));
    expect(() => readNativeAdmission(root)).toThrow();
    for (const text of ['{"version":1}', '{}', nativeV2Identity(base.vaultId).replace('}', ',"optional":true}')]) {
      writeFileSync(marker, text);
      expect(() => readNativeAdmission(root)).toThrow();
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
