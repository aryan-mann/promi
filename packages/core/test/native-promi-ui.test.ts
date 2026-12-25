import { defineTool, schema, type AgentState } from "@promi/runtime/native";
import { expect, it } from "vitest";
import { parsePromiUi, promiUi } from "../src/core/system/product-tools/schemas.js";
import { includeDirectUi, STANDARD_ROOT_MODEL_TOOLS } from "../src/core/system/product-tools/tool-groups.js";

it("offers one provider-facing object and strictly checks the original recursive input", () => {
  expect(promiUi).toMatchObject({ type: "object", required: ["type"], additionalProperties: false });
  const native = schema.compile(promiUi);
  const layout = { type: "row", children: [
    { type: "column", children: [{ type: "markdown", text: "Ready" }] },
    { type: "preset", name: "masonry", args: { images: ["/example.jpg"] } },
  ] };
  for (const input of [layout, { type: "list" }, { type: "describe", name: "masonry" }]) {
    expect(native.check(input)).toBe(true);
    expect(parsePromiUi(input)).toEqual(input);
  }
  expect(() => parsePromiUi({ type: "jsx", height: "120", source: "x" })).toThrow(/height/);
  expect(() => parsePromiUi({ type: "list", source: "x" })).toThrow(/source/);
  expect(() => parsePromiUi({ type: "row", children: [{ type: "image" }] })).toThrow(/children\.0\.path/);
  expect(() => parsePromiUi({ type: "row", children: [{ type: "list" }] })).toThrow(/children\.0\.type/);
});

it("adds only the new direct tool to previous standard root selections, not custom restrictions", () => {
  const ui = defineTool({ name: "promi_ui", description: "UI", parameters: promiUi, async execute() { return { output: [] }; } });
  const original = [...STANDARD_ROOT_MODEL_TOOLS, "learned"];
  const root: AgentState = { tools: [...original], modelTools: [...original] };
  includeDirectUi(root, { tools: [] });
  expect(root.modelTools).toEqual(original);
  includeDirectUi(root, { tools: [ui] });
  includeDirectUi(root, { tools: [ui] });
  expect(root.modelTools).toEqual([...original, "promi_ui"]);
  for (const restricted of [
    { tools: [...original], modelTools: ["read"] },
    { tools: [...original], modelTools: { add: ["read"], remove: ["promi_ui"] } },
    { tools: [...original, "promi_ui"], modelTools: [...original] },
  ]) {
    const before = structuredClone(restricted);
    includeDirectUi(restricted, { tools: [ui] });
    expect(restricted).toEqual(before);
  }
});
