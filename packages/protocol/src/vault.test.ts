import { describe, expect, it } from "vitest";
import { canonicalCredentialEndpoint, credentialEndpointSchema, parseVaultReference, vaultKeySchema, vaultReference, vaultReferenceSchema, vaultStatusSchema, matchesVaultKeyHints, vaultEntryMetadataSchema, vaultCreateSchema, vaultUpdateMetadataSchema, vaultKeySelectionSchema, credentialSelectionDetailsSchema, normalizeVaultKeyHost, vaultKeyHostAllowed } from "./vault.js";

describe("exact credential destinations", () => {
  it("canonicalizes HTTPS endpoints with the same 1000-character configuration bound", () => {
    expect(canonicalCredentialEndpoint("https://EXAMPLE.com:443/transcribe")).toBe("https://example.com/transcribe");
    expect(canonicalCredentialEndpoint("https://example.com")).toBe("https://example.com/");
    expect(credentialEndpointSchema.safeParse(`https://example.com/${"x".repeat(1000)}`).success).toBe(false);
  });
  it.each(["http://example.com", "https:example.com", "https://user:pass@example.com", "https://@example.com", "https://example.com?", "https://example.com#", "https://example.com/?key=x", " https://example.com", "https://example.com/\npath", "https://example.com/\\\\path"]) ("rejects unsafe destination %s", (value) => {
    expect(canonicalCredentialEndpoint(value)).toBeUndefined();
    expect(credentialEndpointSchema.safeParse(value).success).toBe(false);
  });
});

describe("credential metadata and human selection", () => {
  const id = "2ea567a9-f156-4f99-acb9-62fb0dc00951";
  it("normalizes older metadata and bounds private descriptions and explicit hint names", () => {
    expect(vaultEntryMetadataSchema.parse({ id, key: "custom.key", updatedAt: 1, usedBy: [] })).toMatchObject({ description: "", hints: [] });
    expect(vaultCreateSchema.parse({ key: "custom.key", value: "synthetic", description: "Account for captions", hints: ["vendor.api_key"], expectedRevision: 1 }).hints).toEqual(["vendor.api_key"]);
    expect(vaultCreateSchema.safeParse({ key: "custom.key", value: "synthetic", hints: ["*"], expectedRevision: 1 }).success).toBe(false);
    expect(vaultUpdateMetadataSchema.safeParse({ description: "x".repeat(2001), hints: [], expectedRevision: 1 }).success).toBe(false);
  });
  it("matches exact names and explicit tags only, with an optional field wildcard", () => {
    const entry = { key: "custom.key", hints: ["vendor.api_key"] };
    expect(matchesVaultKeyHints(entry)).toBe(true);
    expect(matchesVaultKeyHints(entry, ["*"])).toBe(true);
    expect(matchesVaultKeyHints(entry, [])).toBe(false);
    expect(matchesVaultKeyHints(entry, ["custom.key"])).toBe(true);
    expect(matchesVaultKeyHints(entry, ["vendor.api_key"])).toBe(true);
    expect(matchesVaultKeyHints(entry, ["vendor"])).toBe(false);
    expect(matchesVaultKeyHints({ key: "custom.key" }, ["vendor.api_key"])).toBe(false);
  });
  it("requires identity and revision proof and canonical exact destinations", () => {
    expect(vaultKeySelectionSchema.parse({ reference: "{{custom.key}}", entryId: id, revision: 2 }).entryId).toBe(id);
    expect(vaultKeySelectionSchema.safeParse({ reference: "{{custom.key}}" }).success).toBe(false);
    expect(vaultKeySelectionSchema.safeParse({ reference: "{{custom.key}}", entryId: id, revision: 1.5 }).success).toBe(false);
    const details = { pluginId: "example", field: "apiKey", title: "Choose a key", destination: "https://example.com/", keyHints: ["*"] };
    expect(credentialSelectionDetailsSchema.parse(details)).toEqual(details);
    expect(credentialSelectionDetailsSchema.safeParse({ ...details, destination: "https://EXAMPLE.com" }).success).toBe(false);
    expect(credentialSelectionDetailsSchema.safeParse({ ...details, reference: "unknown" }).success).toBe(false);
    expect(credentialSelectionDetailsSchema.safeParse({ ...details, purpose: "x".repeat(2001) }).success).toBe(false);
  });
});

describe("named credential references", () => {
  it("round-trips names without treating dots as object access", () => {
    expect(vaultReference("cohere.api_key")).toBe("{{cohere.api_key}}");
    expect(parseVaultReference("{{cohere.api_key}}")).toBe("cohere.api_key");
    expect(parseVaultReference("{{Service.account-key}}" )).toBe("Service.account-key");
    expect(vaultStatusSchema.parse({ state: "locked", revision: 3, epoch: 2, hardwareEnrolled: false })).not.toHaveProperty("entries");
  });
  it.each(["Bearer {{cohere.api_key}}", "{{cohere.api_key}} suffix", " {{cohere.api_key}}", "{{ cohere.api_key }}", "{{a..b}}", "{{a.__proto__}}", "{{constructor.key}}", "{{a[0]}}", "{{a()}}", "{{a|eval}}", "{{{{a}}}}", "cohere.api_key"]) ("rejects non-credential syntax %s", (value) => {
    expect(parseVaultReference(value)).toBeUndefined();
    expect(vaultReferenceSchema.safeParse(value).success).toBe(false);
  });
  it("bounds names and rejects prototype segments", () => {
    expect(vaultKeySchema.safeParse("x".repeat(161)).success).toBe(false);
    expect(vaultKeySchema.safeParse("app.prototype.password").success).toBe(false);
    expect(vaultKeySchema.safeParse("app.password").success).toBe(true);
  });
});

describe("vault key hosts", () => {
  it("normalizes host names and https addresses, and refuses anything broader", () => {
    expect(normalizeVaultKeyHost("API.Example.com")).toBe("api.example.com");
    expect(normalizeVaultKeyHost("https://api.example.com/v1?x=1")).toBe("api.example.com");
    expect(normalizeVaultKeyHost("*.example.com")).toBe("*.example.com");
    for (const bad of ["*", "*.com", "http://api.example.com", "https://api.example.com:8443", "https://u:p@api.example.com", "api.*.com", "a b.com", "", "localhost:80", "169.254.169.254", "*.10.0.0.1", "https://127.0.0.1/"]) {
      expect(normalizeVaultKeyHost(bad), bad).toBeUndefined();
    }
  });
  it("matches exact hosts, and *. only for subdomains", () => {
    expect(vaultKeyHostAllowed(["api.example.com"], "api.example.com")).toBe(true);
    expect(vaultKeyHostAllowed(["api.example.com"], "x.api.example.com")).toBe(false);
    expect(vaultKeyHostAllowed(["*.example.com"], "a.b.example.com")).toBe(true);
    expect(vaultKeyHostAllowed(["*.example.com"], "example.com")).toBe(false);
    expect(vaultKeyHostAllowed(["*.example.com"], "evilexample.com")).toBe(false);
    expect(vaultKeyHostAllowed(["*.example.com"], "example.com.evil.net")).toBe(false);
    expect(vaultKeyHostAllowed([], "example.com")).toBe(false);
  });
});
