import { expect, it } from "vitest";
import { credentialFieldRequestSchema, credentialHttpRequestSchema } from "./credential-consumers.js";
import { resolveCredentialField } from "./credential-config.js";
import { pluginConfigurationSchema, pluginUpdateSchema } from "./core.js";

const destination = "https://api.example/v1/operation";
const form = {
  type: "object", additionalProperties: false, properties: {
    provider: { type: "string", title: "Provider", description: "Choose", default: "custom", enum: ["auto", "cloud", "custom"],
      enumOptions: { cloud: { label: "Cloud", credentialSetting: "apiKey", requestCredential: true } } },
    endpoint: { type: "string", title: "Endpoint", description: "Destination", default: "" },
    apiKey: { type: "string", title: "Key", description: "Choose", default: "", format: "secret-ref",
      credentialTargets: { setting: "provider", cases: {
        cloud: { endpoint: destination, keyHints: ["service.api_key"] }, custom: { endpointSetting: "endpoint" },
      } } },
  },
};

it("resolves declared destinations and hints without looking inside an opaque reference", () => {
  const schema = pluginConfigurationSchema.parse(form);
  expect(resolveCredentialField(schema, { provider: "cloud", apiKey: "{{unrelated.name}}" }, "apiKey")).toEqual({ endpoint: destination, keyHints: ["service.api_key"], hosts: [new URL(destination).hostname], auth: { header: "Authorization", prefix: "Bearer " } });
  expect(resolveCredentialField(schema, { endpoint: "https://custom.example/api" }, "apiKey")).toEqual({ endpoint: "https://custom.example/api", keyHints: ["*"], hosts: ["custom.example"], auth: { header: "Authorization", prefix: "Bearer " } });
  expect(resolveCredentialField(schema, { provider: "auto" }, "apiKey")).toEqual({ keyHints: ["*"], hosts: [], auth: { header: "Authorization", prefix: "Bearer " } });
  expect(resolveCredentialField(schema, { endpoint: "https://custom.example/api?key=x" }, "apiKey")).toEqual({ keyHints: ["*"], hosts: [], auth: { header: "Authorization", prefix: "Bearer " } });
  expect(resolveCredentialField(schema, {}, "provider")).toBeUndefined();
});

it("rejects inconsistent target declarations and requestable choices that do not own a credential field", () => {
  for (const credentialTargets of [
    { setting: "missing", cases: { cloud: { endpoint: destination } } },
    { setting: "apiKey", cases: { cloud: { endpoint: destination } } },
    { setting: "provider", cases: { unknown: { endpoint: destination } } },
    { setting: "provider", cases: { custom: { endpointSetting: "endpoint" } } },
    { setting: "provider", cases: { cloud: { endpointSetting: "apiKey" } } },
    { setting: "provider", cases: { cloud: { endpoint: "http://api.example" } } },
    { setting: "provider", cases: { cloud: { endpoint: destination, endpointSetting: "endpoint" } } },
  ]) expect(pluginConfigurationSchema.safeParse({ ...form, properties: { ...form.properties, apiKey: { ...form.properties.apiKey, credentialTargets } } }).success).toBe(false);
  expect(pluginConfigurationSchema.safeParse({ ...form, properties: { ...form.properties, apiKey: { ...form.properties.apiKey, credentialEndpoint: destination } } }).success).toBe(false);
  expect(pluginConfigurationSchema.safeParse({ ...form, properties: { ...form.properties, provider: { ...form.properties.provider,
    enumOptions: { cloud: { label: "Cloud", requestCredential: true } } } } }).success).toBe(false);
});

it("keeps private operations field-based, rejects raw-value/reference/URL overrides and invalid request bodies", () => {
  const field = { field: "apiKey", keyHints: ["cohere.api_key"] };
  expect(credentialFieldRequestSchema.parse(field)).toEqual(field);
  for (const extra of [{ value: "synthetic-not-a-real-secret" }, { reference: "{{other.key}}" }, { pluginId: "forged" }]) {
    expect(credentialFieldRequestSchema.safeParse({ ...field, ...extra }).success).toBe(false);
  }
  const request = { field: "apiKey", endpoint: destination, method: "GET", auth: { type: "header", name: "X-API-Key" } };
  expect(credentialHttpRequestSchema.parse(request).auth).toEqual({ type: "header", name: "X-API-Key", prefix: "" });
  for (const extra of [{ url: "https://other.example" }, { value: "synthetic" }, { reference: "{{other.key}}" }, { body: { type: "text", text: "not a GET body" } }, { headers: { Accept: "json\r\nInjected: bad" } }]) {
    expect(credentialHttpRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false);
  }
});

it("requires selection proof to refer to the same configured reference, with a stable UUID and revision", () => {
  const selection = { reference: "{{account.primary}}", entryId: "00000000-0000-4000-8000-000000000001", revision: 4, consumer: "plugin:fixture:field:digest", endpoint: destination };
  expect(pluginUpdateSchema.parse({ configuration: { apiKey: selection.reference }, credentialSelections: { apiKey: selection } }).credentialSelections?.apiKey).toEqual(selection);
  for (const invalid of [{ ...selection, entryId: "a name is not an identity" }, { ...selection, revision: -1 }, { ...selection, reference: "{{different.name}}" }]) {
    expect(pluginUpdateSchema.safeParse({ configuration: { apiKey: selection.reference }, credentialSelections: { apiKey: invalid } }).success).toBe(false);
  }
});
