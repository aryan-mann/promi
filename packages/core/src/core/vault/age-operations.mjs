import * as age from "age-encryption";

const MAX_TEXT = 12 * 1024 * 1024;
const MAX_CAPSULE = 16384;

function bounded(value, max) {
  if (typeof value !== "string" || value.length === 0 || value.length > max) throw new Error("CRYPTO");
  return value;
}

function decode(text) {
  bounded(text, MAX_TEXT);
  const bytes = age.armor.decode(text);
  // Canonical armor only: no appended plaintext, ignored suffix, or concatenated files.
  if (age.armor.encode(bytes) !== text) throw new Error("CRYPTO");
  return bytes;
}

function hardwareBytes(text) {
  // Standard armor is accepted for discoverable credentials; the UI carrier additionally
  // holds a public credential handle needed by non-discoverable security keys.
  if (text.startsWith("-----BEGIN AGE ENCRYPTED FILE-----\n")) return decode(text);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error("CRYPTO");
  const bytes = Buffer.from(text, "base64");
  if (bytes.toString("base64") !== text) throw new Error("CRYPTO");
  const carrier = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!carrier || typeof carrier !== "object" || Array.isArray(carrier) || Object.keys(carrier).sort().join(",") !== "ciphertext,credential,version"
    || carrier.version !== 1 || typeof carrier.credential !== "string" || !carrier.credential.length || carrier.credential.length > 2048
    || typeof carrier.ciphertext !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(carrier.ciphertext)) throw new Error("CRYPTO");
  const ciphertext = Buffer.from(carrier.ciphertext, "base64");
  if (ciphertext.toString("base64") !== carrier.ciphertext) throw new Error("CRYPTO");
  return ciphertext;
}

function header(bytes) {
  const text = new TextDecoder().decode(bytes.subarray(0, 8192));
  const end = text.indexOf("\n--- ");
  if (!text.startsWith("age-encryption.org/v1\n") || end < 0) throw new Error("CRYPTO");
  const macEnd = text.indexOf("\n", end + 1);
  if (macEnd < 0 || bytes.length < macEnd + 1 + 32) throw new Error("CRYPTO");
  return text.slice(0, macEnd);
}

/** Fixture workers may lower only their encryption work factor. Production leaves it undefined. */
export async function runAgeOperation(request, fixtureWorkFactor) {
  if (!request || typeof request !== "object") throw new Error("CRYPTO");
  if (request.op === "generate") return await age.generateIdentity();
  const text = bounded(request.text, MAX_TEXT);
  if (request.op === "hardware") {
    bounded(text, MAX_CAPSULE);
    const h = header(hardwareBytes(text));
    if (!/^age-encryption\.org\/v1\n-> age-encryption\.org\/fido2prf [A-Za-z0-9+/]{22}\n[A-Za-z0-9+/]{43}\n--- [A-Za-z0-9+/]{43}$/.test(h)) throw new Error("CRYPTO");
    // This verifies framing, NOT possession or decryptability of the browser PRF key.
    return "";
  }
  if (request.op === "sealIdentity" || request.op === "sealPassword") {
    const e = new age.Encrypter();
    if (request.op === "sealIdentity") {
      const identity = bounded(request.identity, 512);
      e.addRecipient(await age.identityToRecipient(identity));
    } else {
      const password = bounded(request.password, 1024);
      if (fixtureWorkFactor !== undefined) e.setScryptWorkFactor(fixtureWorkFactor);
      e.setPassphrase(password);
    }
    return age.armor.encode(await e.encrypt(text));
  }
  const bytes = decode(text);
  const h = header(bytes);
  const d = new age.Decrypter();
  if (request.op === "openIdentity") {
    d.addIdentity(bounded(request.identity, 512));
  } else if (request.op === "openPassword") {
    // Bound attacker-controlled KDF cost before calling age's scrypt implementation.
    const factor = /^-> scrypt [A-Za-z0-9+/]+ ([0-9]+)$/m.exec(h)?.[1];
    if (!factor || Number(factor) < 10 || Number(factor) > 18) throw new Error("CRYPTO");
    d.addPassphrase(bounded(request.password, 1024));
  } else throw new Error("CRYPTO");
  return await d.decrypt(bytes, "text");
}
