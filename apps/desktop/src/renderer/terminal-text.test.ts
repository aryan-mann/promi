import { describe, expect, it } from "vitest";

import { terminalTextContent, terminalTextParts } from "./terminal-text.js";

function osc8(label: string, href: string): string {
  return `\u001B]8;;${href}\u001B\\${label}\u001B]8;;\u001B\\`;
}

describe("terminal extension text", () => {
  it("turns OSC 8 into typed HTTP link segments", () => {
    expect(terminalTextParts(`Open ${osc8("authorization page", "https://auth.example/oauth?state=abc")}.`))
      .toEqual([
        { kind: "text", value: "Open " },
        {
          kind: "link",
          value: "authorization page",
          href: "https://auth.example/oauth?state=abc",
        },
        { kind: "text", value: "." },
      ]);
  });

  it("collapses an immediately repeated OSC link fallback URL", () => {
    const href = "https://auth.example/oauth?state=abc&resource=mcp";
    const value = `Complete OAuth\n\n${osc8("Open authorization page", href)}\n${href}\n\nPaste the callback URL.`;

    expect(terminalTextParts(value)).toEqual([
      { kind: "text", value: "Complete OAuth\n\n" },
      { kind: "link", value: "Open authorization page", href },
      { kind: "text", value: "\n\nPaste the callback URL." },
    ]);
  });

  it("keeps unsafe OSC destinations inert", () => {
    expect(terminalTextParts(osc8("Do not run", "javascript:alert(1)")))
      .toEqual([{ kind: "text", value: "Do not run" }]);
  });

  it("strips ANSI styling, unsupported controls, and complete non-link OSC commands", () => {
    const value = "\u001B[31mRed\u001B[0m\u0001 text \u001B]0;window title\u0007done";
    expect(terminalTextParts(value)).toEqual([{ kind: "text", value: "Red text done" }]);
  });

  it("removes a terminated OSC opener when its closing link sequence is missing", () => {
    const value = "Before \u001B]8;;https://auth.example/oauth\u001B\\Open authorization page";
    expect(terminalTextContent(value)).toBe("Before Open authorization page");
    expect(terminalTextContent(value)).not.toContain("\u001B");
  });

  it("drops an unclosed OSC command instead of exposing its control payload", () => {
    expect(terminalTextContent("Before\n\u001B]8;;https://auth.example/oauth"))
      .toBe("Before\n");
  });

  it("does not collapse a different fallback URL", () => {
    const href = "https://auth.example/one";
    expect(terminalTextContent(`${osc8("Open", href)}\nhttps://auth.example/two`))
      .toBe("Open\nhttps://auth.example/two");
  });
});
