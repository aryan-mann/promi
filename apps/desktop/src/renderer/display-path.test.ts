import { describe, expect, it } from "vitest";

import { displayPath } from "./display-path.js";

describe("displayPath", () => {
  it("collapses Linux, macOS, and Windows user-home roots", () => {
    expect(displayPath("/home/example/.agents-dev/workspace"))
      .toBe("~/.agents-dev/workspace");
    expect(displayPath("/Users/example/.agents/workspace"))
      .toBe("~/.agents/workspace");
    expect(displayPath("C:\\Users\\example\\.agents\\workspace"))
      .toBe("~/.agents/workspace");
  });

  it("keeps only the final 27 characters after a leading ellipsis", () => {
    const shown = displayPath("/var/lib/promi/a/very/long/directory/with/a/file.txt");

    expect(shown).toHaveLength(30);
    expect(shown.startsWith("...")).toBe(true);
    expect("/var/lib/promi/a/very/long/directory/with/a/file.txt".endsWith(shown.slice(3)))
      .toBe(true);
  });
});
