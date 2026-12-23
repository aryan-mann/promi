import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Button } from "./button.js";

describe("Button", () => {
  it("keeps shared layout styles for standard buttons", () => {
    const markup = renderToStaticMarkup(createElement(Button, null, "Save"));

    expect(markup).toContain("data-variant=\"default\"");
    expect(markup).toContain("inline-flex");
    expect(markup).toContain("justify-center");
    expect(markup).toContain("h-8");
  });

  it("leaves layout to bespoke component styles when unstyled", () => {
    const markup = renderToStaticMarkup(createElement(
      Button,
      { unstyled: true, className: "chat-row" },
      "Chat",
    ));

    expect(markup).toContain("data-variant=\"unstyled\"");
    expect(markup).toContain("chat-row");
    expect(markup).not.toContain("inline-flex");
    expect(markup).not.toContain("justify-center");
    expect(markup).not.toContain("h-8");
  });
});
