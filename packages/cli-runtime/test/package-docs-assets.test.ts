import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Real archive only: no app entries are evaluated and no application starts.
const archive = process.env.PROMI_PACKAGE_ARCHIVE;
describe.runIf(Boolean(archive))("compiled documentation assets", () => {
  it("ships product/development documentation without the local screenshot assets", () => {
    const entries = execFileSync("tar", ["-tzf", resolve(archive!)], { encoding: "utf8" })
      .split("\n").map(entry => entry.replace(/^\.\//, ""));
    expect(entries).toEqual(expect.arrayContaining([
      "promi/packages/core/dist/product-docs/start.md",
      "promi/packages/core/dist/product-docs/ui.md",
      "promi/packages/core/dist/product-docs/onboarding.md",
      "promi/packages/core/dist/product-docs/features/message-ui.md",
      "promi/packages/core/dist/product-docs/dev/start.md",
    ]));
    expect(entries.some(entry => entry === "promi/packages/core/dist/product-docs/tour.html" ||
      entry.startsWith("promi/docs/tour/"))).toBe(false);
  });
});
