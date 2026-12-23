import { describe, expect, it } from "vitest";
import { CALL_TOOLS, createToolGatewayExtension } from "../src/tool-gateway";

const jsonSchema = (schema: unknown): Record<string, unknown> => {
  const s = schema as { toJSON?: () => unknown };
  return (typeof s.toJSON === "function" ? s.toJSON() : schema) as Record<string, unknown>;
};

describe("call_tools schema", () => {
  it("declares its arguments as a JSON object so model clients decode them", () => {
    const extension = createToolGatewayExtension() as unknown as { tools: { name: string; parameters: unknown }[] };
    const call = extension.tools.find(tool => tool.name === CALL_TOOLS);
    expect(call).toBeDefined();
    const properties = jsonSchema(call!.parameters).properties as Record<string, Record<string, unknown>>;
    // An untyped field reaches execute() as a raw string ("parameters must be an object").
    expect(properties.parameters).toMatchObject({ type: "object" });
  });
});
