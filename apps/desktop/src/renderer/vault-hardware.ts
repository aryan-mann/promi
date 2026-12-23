import {
  fetchVaultHardwareCapsule, finishVaultHardware, prepareVaultHardware, unlockVaultWithIdentity,
} from "@promi/client";
import type { CoreConnection } from "@promi/protocol";

const MAX_CAPSULE = 16384;

export function vaultHardwareAvailable(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && ["https:", "http:"].includes(window.location.protocol)
    && window.location.hostname.length > 0 && typeof PublicKeyCredential !== "undefined";
}

function encode(bytes: Uint8Array): string {
  // Binary bytes, never Unicode strings, go into btoa. Inputs are tightly bounded.
  if (bytes.length > MAX_CAPSULE) throw new Error("Capsule too large");
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const result = btoa(binary);
  if (result.length > MAX_CAPSULE) throw new Error("Capsule too large");
  return result;
}

function decode(value: string): Uint8Array {
  if (!value.length || value.length > MAX_CAPSULE || !/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) throw new Error("Invalid capsule");
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function check(signal: AbortSignal) {
  signal.throwIfAborted();
  if (!vaultHardwareAvailable()) throw new Error("Passkey encryption unavailable");
}

/** Called only from an explicit enrollment gesture. PRF encrypts the identity, not mere authentication. */
export async function enrollVaultHardware(
  connection: CoreConnection, password: string, epoch: number,
  type: "passkey" | "security-key", signal: AbortSignal,
): Promise<void> {
  check(signal);
  const age = await import("age-encryption");
  check(signal);
  let preparation: Awaited<ReturnType<typeof prepareVaultHardware>> | undefined;
  let recovered = "";
  try {
    preparation = await prepareVaultHardware(connection, password, epoch);
    password = "";
    check(signal);
    const credential = await age.webauthn.createCredential({ type, keyName: "Promi Credentials Vault" });
    check(signal);
    const encrypter = new age.Encrypter();
    encrypter.addRecipient(new age.webauthn.WebAuthnRecipient({ identity: credential }));
    const encrypted = await encrypter.encrypt(preparation.identity);
    check(signal);
    // Verify PRF decryption before committing enrollment. This may prompt a second time.
    const decrypter = new age.Decrypter();
    decrypter.addIdentity(new age.webauthn.WebAuthnIdentity({ identity: credential }));
    recovered = await decrypter.decrypt(encrypted, "text");
    if (recovered !== preparation.identity) throw new Error("Verification failed");
    recovered = "";
    check(signal);
    // Include the non-secret credential handle so non-discoverable security keys also work.
    const capsule = encode(new TextEncoder().encode(JSON.stringify({ version: 1, credential, ciphertext: encode(encrypted) })));
    await finishVaultHardware(connection, {
      enrollmentId: preparation.enrollmentId, capsule, credentialId: credential, expectedEpoch: preparation.epoch,
    });
  } finally {
    preparation = undefined;
    recovered = "";
    password = "";
  }
}

/** Password remains an independent fallback if WebAuthn PRF is unsupported or cancelled. */
export async function unlockVaultHardware(connection: CoreConnection, signal: AbortSignal): Promise<void> {
  check(signal);
  const age = await import("age-encryption");
  const capsule = await fetchVaultHardwareCapsule(connection);
  check(signal);
  const payload: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decode(capsule.capsule)));
  if (typeof payload !== "object" || payload === null || !("version" in payload) || payload.version !== 1
    || !("credential" in payload) || typeof payload.credential !== "string" || payload.credential.length > 2048
    || !("ciphertext" in payload) || typeof payload.ciphertext !== "string") throw new Error("Invalid capsule");
  const decrypter = new age.Decrypter();
  decrypter.addIdentity(new age.webauthn.WebAuthnIdentity({ identity: payload.credential }));
  let identity = "";
  try {
    identity = await decrypter.decrypt(decode(payload.ciphertext), "text");
    if (!identity.length || identity.length > 512) throw new Error("Invalid identity");
    check(signal);
    await unlockVaultWithIdentity(connection, identity, capsule.epoch);
  } finally {
    identity = "";
  }
}
