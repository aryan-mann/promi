import { describe, expect, it } from "vitest";

import { scriptResultLayout } from "./script-result-layout.js";

const header = { type: "text", text: "Script completed\nWall time 0.4 seconds\nOutput:\n" };

describe("script result layout", () => {
  it("names each output block after the tool whose result it is, numbering the rest", () => {
    const layout = scriptResultLayout({
      content: [header, { type: "text", text: "a" }, { type: "text", text: "b" }, { type: "image" }, { type: "text", text: "c" }],
      details: { calls: [], outputTools: ["threads_read", null, null, "mcp"] },
    });
    expect(layout.summary).toBe("Script completed · Wall time 0.4 seconds");
    expect(layout.sections.map((section) => section.label)).toEqual(["threads_read", "2", "3", "mcp"]);
    expect(layout.sections[2]?.part).toEqual({ type: "image" });
  });

  it("tells repeated tools apart and numbers everything without a usable mapping", () => {
    const parts = [{ type: "text", text: "x" }, { type: "text", text: "y" }, { type: "text", text: "z" }];
    expect(scriptResultLayout({ content: [header, ...parts], details: { outputTools: ["bash", "read", "bash"] } })
      .sections.map((section) => section.label)).toEqual(["bash (1)", "read", "bash (2)"]);
    // A mapping that does not line up with the blocks is ignored rather than guessed at.
    expect(scriptResultLayout({ content: [header, ...parts], details: { outputTools: ["bash"] } })
      .sections.map((section) => section.label)).toEqual(["1", "2", "3"]);
    // Results without Pi's header (mcpScript) still split into numbered blocks.
    const plain = scriptResultLayout({ content: parts });
    expect(plain.summary).toBeUndefined();
    expect(plain.sections.map((section) => section.label)).toEqual(["1", "2", "3"]);
  });
});
