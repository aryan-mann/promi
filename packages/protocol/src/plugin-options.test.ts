import { expect, it } from "vitest";
import { pluginConfigurationSchema, pluginStateSchema } from "./core.js";

const choice = { type: "string", title: "Provider", description: "Choose a service", default: "auto",
  enum: ["auto", "cloud", "local"], enumOptions: {
    auto: { label: "Auto", autoFrom: ["cloud"] },
    cloud: { label: "Cloud", requiresEnv: ["SERVICE_API_KEY"] },
    local: { label: "Local", disabledReason: "Not implemented yet." },
  } };
const credential = { type: "string", title: "Key", description: "Select a key", default: "", format: "secret-ref", credentialEndpoint: "https://example.com/transcribe" };
const form = (property: object) => ({ type: "object", properties: { provider: property }, required: [], additionalProperties: false });

it("accepts declarative choice availability and non-secret projected status", () => {
  const schema = pluginConfigurationSchema.parse(form(choice));
  const state = pluginStateSchema.parse({
    id: "example", name: "Example", description: "Example", category: "Optional features", source: "Optional",
    activation: "disabled", preference: "disabled", status: "disabled", installed: true, enabled: false, canDisable: true,
    configurationSchema: schema, configuration: { provider: "cloud" },
    configurationAvailability: { provider: { cloud: { available: false, message: "Set SERVICE_API_KEY privately." } } },
  });
  expect(state.configuration.provider).toBe("cloud");
  expect(state.configurationAvailability?.provider?.cloud?.available).toBe(false);
});

it("accepts exact key hints only on credential fields and validates choice credential links", () => {
  const schema = (apiKey: object, credentialSetting = "apiKey") => ({ type: "object", additionalProperties: false,
    properties: { apiKey, provider: { ...choice, enumOptions: { ...choice.enumOptions,
      cloud: { ...choice.enumOptions.cloud, credentialSetting } } } } });
  expect(pluginConfigurationSchema.parse(schema({ ...credential, keyHints: ["cohere.api_key", "*"] })).properties.apiKey).toHaveProperty("keyHints", ["cohere.api_key", "*"]);
  expect(pluginConfigurationSchema.parse(schema(credential)).properties.apiKey).not.toHaveProperty("keyHints");
  for (const keyHints of [["cohere.*"], ["{{cohere.api_key}}"], ["a.__proto__"], [""]]) {
    expect(pluginConfigurationSchema.safeParse(schema({ ...credential, keyHints })).success).toBe(false);
  }
  expect(pluginConfigurationSchema.safeParse(schema(credential, "missing")).success).toBe(false);
  expect(pluginConfigurationSchema.safeParse(form({ ...choice, keyHints: ["*"] })).success).toBe(false);
  expect(pluginConfigurationSchema.safeParse(schema({ ...credential, default: "{{service.key}}" })).success).toBe(false);
  expect(pluginConfigurationSchema.safeParse(schema({ ...credential, credentialEndpointSetting: "provider" })).success).toBe(false);
});

it.each([
  { ...choice, enum: undefined },
  { ...choice, format: "model-ref" },
  { ...choice, enumOptions: { other: { label: "Other" } } },
  { ...choice, enumOptions: { cloud: { label: "Cloud", requiresEnv: ["api-key"] } } },
  { ...choice, enumOptions: { cloud: { label: "Cloud", requiresEnv: [] } } },
  { ...choice, enumOptions: { ...choice.enumOptions, auto: { label: "Auto", autoFrom: ["auto"] } } },
  { ...choice, enumOptions: { ...choice.enumOptions, auto: { label: "Auto", autoFrom: ["unknown"] } } },
  { ...choice, enumOptions: { ...choice.enumOptions, auto: { label: "Auto", autoFrom: ["local"] } } },
  { ...choice, enumOptions: { ...choice.enumOptions, auto: { label: "Auto", autoFrom: ["cloud"], requiresEnv: ["SOME_KEY"] } } },
])("rejects inconsistent choice metadata %#", property => {
  expect(pluginConfigurationSchema.safeParse(form(property)).success).toBe(false);
});
