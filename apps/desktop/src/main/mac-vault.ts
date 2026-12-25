import { randomBytes, randomUUID } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dialog, safeStorage, systemPreferences } from "electron";
import { fetchVaultStatus, setupVault, unlockVault } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { z } from "zod";

const binding = z.object({ version: z.literal(1), vaultId: z.uuid(), password: z.string().min(1).max(1024) }).strict();
const target = { vaultId: z.uuid(), epoch: z.number().int().nonnegative() };
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status"), vaultId: z.uuid() }).strict(),
  z.object({ action: z.literal("setup") }).strict(),
  z.object({ action: z.literal("unlock"), ...target }).strict(),
  z.object({ action: z.literal("remember"), ...target, password: binding.shape.password }).strict(),
  z.object({ action: z.literal("forget"), ...target, password: binding.shape.password }).strict(),
]);

async function confirmUnlock() {
  if (systemPreferences.canPromptTouchID()) {
    await systemPreferences.promptTouchID("unlock your Promi Vault");
    return true;
  }
  const result = await dialog.showMessageBox({
    message: "Unlock Promi Vault on this Mac?",
    detail: "Allow Promi to use the login Keychain for this Vault.",
    buttons: ["Unlock", "Cancel"], defaultId: 1, cancelId: 1,
  });
  return result.response === 0;
}

// Electron uses the Mac login Keychain to protect the encryption key.
// Only the native host handles unwrapped credentials. Never return them to a page.
export function macVault(root: string, connection: () => CoreConnection | undefined) {
  let busy = false;
  const location = (id: string) => join(root, "mac-vault-" + z.uuid().parse(id) + ".bin");
  async function exists(id: string) {
    const stat = await lstat(location(id)).catch(() => undefined);
    return !!stat && stat.isFile() && stat.nlink === 1 && stat.size <= 16384 &&
      (stat.mode & 0o077) === 0 && stat.uid === process.getuid?.();
  }
  async function save(vaultId: string, password: string) {
    const value = JSON.stringify(binding.parse({ version: 1, vaultId, password }));
    const encrypted = await safeStorage.encryptStringAsync(value);
    if ((await safeStorage.decryptStringAsync(encrypted)).result !== value) throw new Error("Keychain verification failed");
    const path = location(vaultId);
    const tmp = path + "." + randomUUID();
    try {
      await writeFile(tmp, encrypted, { flag: "wx", mode: 0o600, flush: true });
      await rename(tmp, path);
    } finally { await rm(tmp, { force: true }); }
  }
  return async (core: CoreConnection, body: unknown) => {
    const input = command.parse(body);
    if (input.action === "status") return { saved: await exists(input.vaultId) };
    if (busy || connection() !== core) throw new Error("Vault unavailable");
    busy = true;
    try {
      const current = await fetchVaultStatus(core);
      if (input.action === "setup") {
        if (current.state !== "not-configured" || !await safeStorage.isAsyncEncryptionAvailable()) return { failed: true };
        const password = randomBytes(20).toString("hex").toUpperCase().replace(/(.{4})(?=.)/g, "$1-");
        const answer = await dialog.showMessageBox({
          message: "Save your Vault recovery code",
          detail: "Keep this code in your password manager. You’ll need it if you lose access to this Mac’s Keychain. It’s shown only once.\n\n" + password,
          buttons: ["I’ve saved it · Create Vault", "Cancel"], cancelId: 1, defaultId: 1,
        });
        if (answer.response !== 0 || connection() !== core) return { cancelled: true };
        const result = await setupVault(core, password);
        if (!result.vaultId) return { failed: true };
        await save(result.vaultId, password);
        return { saved: true };
      }
      if (current.vaultId !== input.vaultId || current.epoch !== input.epoch) return { failed: true };
      if (input.action === "unlock") {
        if (!await exists(input.vaultId) || !await confirmUnlock()) return { cancelled: true };
        const encrypted = await readFile(location(input.vaultId));
        const decrypted = await safeStorage.decryptStringAsync(encrypted);
        const value = binding.parse(JSON.parse(decrypted.result));
        if (value.vaultId !== input.vaultId || connection() !== core) return { failed: true };
        await unlockVault(core, value.password, input.epoch);
        if (decrypted.shouldReEncrypt) await save(input.vaultId, value.password);
        return { saved: true };
      }
      // A recovery secret must actually decrypt this vault before enabling or removing Keychain.
      const verified = await unlockVault(core, input.password, input.epoch);
      if (verified.vaultId !== input.vaultId || connection() !== core) return { failed: true };
      if (input.action === "forget") {
        await rm(location(input.vaultId), { force: true });
        return { saved: false };
      }
      if (!await safeStorage.isAsyncEncryptionAvailable()) return { failed: true };
      await save(input.vaultId, input.password);
      return { saved: true };
    } finally { busy = false; }
  };
}
