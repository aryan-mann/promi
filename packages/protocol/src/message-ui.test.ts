import { describe, expect, it } from "vitest";
import { messageUiAnswerSchema, messageUiPropsSchema, messageUiRegistrySchema, type MessageComponent } from "./message-ui.js";
import { parseMessageUi } from "./message-ui-parser.js";
const component: MessageComponent = { name: "demo:card", description: "Card", contractVersion: 1, props: { type: "object", properties: {}, required: [], additionalProperties: false }, template: "<html:p>Card</html:p>", children: false, generation: "test" };
describe("bounded immutable message UI contracts", () => {
  it("deeply freezes validated catalogue snapshots", () => {
    const registry = messageUiRegistrySchema.parse({ revision: "one", components: [component] });
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.components)).toBe(true);
    expect(Object.isFrozen(registry.components[0]?.props.properties)).toBe(true);
    expect(parseMessageUi('<promi:ui version="1" id="a"><demo:card /></promi:ui>', registry.components)[0]?.errors).toEqual([]);
  });
  it("rejects duplicate names and aggregate registry/props sizes", () => {
    expect(() => messageUiRegistrySchema.parse({ revision: "one", components: [component, component] })).toThrow();
    const components = Array.from({ length: 25 }, (_, index) => ({ ...component, name: `demo:c${index}`, template: "x".repeat(49_000) }));
    expect(() => messageUiRegistrySchema.parse({ revision: "one", components })).toThrow(/byte limit/u);
    expect(() => messageUiPropsSchema.parse({ type: "object", properties: { word: { type: "string", enum: Array.from({ length: 50 }, () => "x".repeat(1_000)) } }, additionalProperties: false })).toThrow(/byte limit/u);
  });
  it("bounds structural replacement before allocating repeated large values", () => {
    const large: MessageComponent = { ...component, name: "demo:large", props: { ...component.props, properties: { copy: { type: "string", default: "x".repeat(9_000) } } }, template: `<html:p>${"{{copy}}".repeat(600)}</html:p>` };
    expect(parseMessageUi('<promi:ui version="1" id="a"><demo:large /></promi:ui>', [large])[0]?.errors).toContain("Bound value limit exceeded");
  });
  it("bounds reply bytes, not only individual field characters", () => {
    expect(() => messageUiAnswerSchema.parse({ messageId: "m-1", uiId: "a", registryRevision: "one", values: { first: "é".repeat(10_000), second: "é".repeat(10_000), third: "é".repeat(10_000) } })).toThrow(/byte limit/u);
  });
  it("rejects duplicate UI/local IDs and accepts normal whitespace in closing tags", () => {
    const source = '<promi:ui version="1" id="a"><html:p id="repeat"/><html:p id="repeat"/></promi:ui>';
    expect(parseMessageUi(source)[0]?.errors).toContain("Duplicate local id");
    const duplicate = '<promi:ui version="1" id="a"><promi:submit /></promi:ui>';
    expect(parseMessageUi(duplicate + "\n" + duplicate).every((doc) => doc.errors.includes("Duplicate UI id") && !doc.complete)).toBe(true);
    expect(parseMessageUi('<promi:ui version="1" id="a"><html:p>Fine</html:p></promi:ui >')[0]?.complete).toBe(true);
  });
});
