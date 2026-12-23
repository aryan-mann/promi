/** ALL UNRUN. Pure differential units; no worker, crypto or external state. */
import { describe, expect, it } from "vitest";
import { parseVaultEnvelope, parseVaultEnvelopeValue } from "../src/core/vault/envelope.js";
import { VaultError } from "../src/core/vault/errors.js";
import { originalEnvelopeSchema, originalVaultEnvelope } from "./fixtures/original-vault-envelope.js";

const base = { version: 1, vaultId: "12345678-abcd-4abc-8abc-123456789abc", revision: 0, epoch: 0,
  keyCapsule: "synthetic-key-ciphertext", dataCapsule: "synthetic-data-ciphertext" };
function outcome(parse: () => unknown) {
  try { return { data: parse() }; }
  catch (error) {
    if (!(error instanceof VaultError)) throw error;
    expect(error.message).toBe(error.code);
    expect(error.cause).toBeUndefined();
    expect(Object.keys(error).sort()).toEqual(["code", "name"]);
    return { code: error.code };
  }
}
function equivalentText(text: string) {
  expect(outcome(() => parseVaultEnvelope(text))).toStrictEqual(outcome(() => originalVaultEnvelope(text)));
}
function equivalentValue(value: unknown) {
  const oracle = originalEnvelopeSchema.safeParse(value);
  if (oracle.success) expect(parseVaultEnvelopeValue(value)).toStrictEqual(oracle.data);
  else expect(outcome(() => parseVaultEnvelopeValue(value))).toEqual({ code: "CORRUPT" });
}

// New discoveries belong here as explicit regression cases, in addition to the matrix.
describe("complete v1 envelope equivalence to ORIGINAL actual Zod schema", () => {
  it("keeps JSON/version precedence, duplicate keys, lexical numbers and malformed input", () => {
    for (const text of ["", "{", "undefined", "NaN", "\ufeff{}", "null", "true", "1", '"x"', "[]", "[1]", "{}",
      '{"version":null}', '{"version":"1"}', '{"version":{}}', '{"version":2,"extra":true}',
      JSON.stringify(base), JSON.stringify({ ...base, hardwareCapsule: "synthetic" }),
      JSON.stringify(base).replace('"revision":0', '"revision":-0'),
      JSON.stringify(base).replace('"revision":0', '"revision":1e309'),
      JSON.stringify(base).replace('"revision":0', '"revision":1.0'),
      JSON.stringify(base).replace('"version":1', '"version":2,"version":1'),
      JSON.stringify(base).replace('"version":1', '"version":1,"version":2'),
      JSON.stringify(base).replace('"version":1', '"__proto__":{},"version":1'),
      " \n" + JSON.stringify(base) + "\r\n"]) equivalentText(text);
    expect(outcome(() => parseVaultEnvelope('{"version":2}'))).toEqual({ code: "UNSUPPORTED_VERSION" });
    expect(outcome(() => parseVaultEnvelope('{}'))).toEqual({ code: "CORRUPT" });
  });

  it("compares every field against wrong types, missing values, non-finite/safe bounds and strict extras", () => {
    const badAndBoundary: unknown[] = [undefined, null, false, true, [], {}, 0, -0, 1, -1, 1.5,
      NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER - 2, Number.MAX_SAFE_INTEGER - 1,
      Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, Number.MIN_VALUE, "", "1", " ", "\u0000", "😀"];
    for (const key of Object.keys(base).concat("hardwareCapsule")) {
      for (const value of badAndBoundary) {
        const candidate = { ...base, [key]: value };
        equivalentValue(candidate);
        equivalentText(JSON.stringify(candidate));
      }
      const candidate: Record<string, unknown> = { ...base };
      delete candidate[key]; equivalentValue(candidate); equivalentText(JSON.stringify(candidate));
    }
    for (const key of ["extra", "entries", "bindings", "identity", "constructor", "prototype", "__proto__"]) {
      equivalentText(JSON.stringify({ ...base, [key]: null }));
      equivalentValue({ ...base, [key]: undefined });
    }
  });

  it("covers UUID version/variant/case and the original nil/max and newline edge behavior", () => {
    const ids = [base.vaultId, base.vaultId.toUpperCase(), "00000000-0000-0000-0000-000000000000",
      "ffffffff-ffff-ffff-ffff-ffffffffffff", "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
      "12345678abcd4abc8abc123456789abc", "{" + base.vaultId + "}", " " + base.vaultId,
      base.vaultId + " ", ...["\n", "\r", "\r\n", "\u2028", "\u2029", "\n\n"].map(end => base.vaultId + end)];
    for (const version of "0123456789abcdefABCDEF") for (const variant of "0123456789abcdefABCDEF") {
      ids.push(`12345678-abcd-${version}abc-${variant}abc-123456789abc`);
    }
    for (const vaultId of ids) { equivalentValue({ ...base, vaultId }); equivalentText(JSON.stringify({ ...base, vaultId })); }
    // Prevent accidentally replacing the oracle with the narrower native-marker regex.
    expect(parseVaultEnvelopeValue({ ...base, vaultId: ids[2] }).vaultId).toBe(ids[2]);
    expect(parseVaultEnvelopeValue({ ...base, vaultId: base.vaultId.toUpperCase() }).vaultId).toBe(base.vaultId.toUpperCase());
  });

  it("matches the installed Unicode code-point length contract, not bytes or UTF-16 units", () => {
    for (const [key, maximum] of [["keyCapsule", 16384], ["hardwareCapsule", 16384], ["dataCapsule", 12 * 1024 * 1024]] as const) {
      for (const length of [0, 1, maximum - 1, maximum, maximum + 1]) {
        equivalentValue({ ...base, [key]: "x".repeat(length) });
        equivalentText(JSON.stringify({ ...base, [key]: "x".repeat(length) }));
      }
      for (const value of ["😀".repeat(maximum / 2), "😀".repeat(maximum / 2) + "x", "😀".repeat(maximum), "😀".repeat(maximum) + "x", "\ud800", "\u0000", "\n"]) {
        equivalentValue({ ...base, [key]: value });
      }
    }
  });

  it("preserves value-parser optional/inherited/enumeration behavior and fresh output", () => {
    const explicit = { ...base, hardwareCapsule: undefined };
    equivalentValue(base); equivalentValue(explicit);
    equivalentValue(Object.assign(Object.create({ extra: true }), base));
    equivalentValue(Object.assign(Object.create(base), {}));
    equivalentValue(Object.assign(Object.create({ hardwareCapsule: undefined }), base));
    equivalentValue(Object.defineProperty({ ...base }, "extra", { value: true, enumerable: false }));
    equivalentValue({ ...base, [Symbol("ignored")]: true });
    equivalentValue(new Date()); equivalentValue([]);
    const result = parseVaultEnvelopeValue(explicit);
    expect(Object.hasOwn(result, "hardwareCapsule")).toBe(true);
    expect(result).not.toBe(explicit);
    expect(Object.is(parseVaultEnvelopeValue({ ...base, epoch: -0 }).epoch, -0)).toBe(true);
  });

  it("grows deterministic mixed mutations without randomness or copying parser predicates", () => {
    const mutations: Array<(value: Record<string, unknown>) => void> = [
      v => { v.version = 2; }, v => { delete v.version; }, v => { v.epoch = -1; },
      v => { v.revision = Number.MAX_SAFE_INTEGER; }, v => { v.vaultId = base.vaultId.toUpperCase(); },
      v => { v.keyCapsule = ""; }, v => { v.dataCapsule = "\ud800"; },
      v => { v.hardwareCapsule = null; }, v => { v.extra = undefined; }, v => { v.extra = true; },
    ];
    for (const a of mutations) for (const b of mutations) {
      const candidate: Record<string, unknown> = { ...base }; a(candidate); b(candidate);
      equivalentValue(candidate); equivalentText(JSON.stringify(candidate));
    }
  });

  it("retains publication error mappings without introducing alternate validation", () => {
    for (const code of ["CORRUPT", "LIMIT_EXCEEDED", "IO"] as const) {
      expect(outcome(() => parseVaultEnvelopeValue({ ...base, extra: true }, code))).toEqual({ code });
      expect(parseVaultEnvelopeValue(base, code)).toStrictEqual(originalEnvelopeSchema.parse(base));
    }
  });
});
