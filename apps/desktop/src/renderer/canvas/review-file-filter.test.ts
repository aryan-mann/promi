import { describe, expect, it } from "vitest";

import { createReviewFileFilter } from "./review-file-filter.js";

const paths = [
  "src/hello.ts",
  "src/hello-view.html",
  "src/nested/say-hello.tsx",
  "src/world.ts",
  ".github/hello.yml",
];

function matching(source: string): string[] {
  const filter = createReviewFileFilter(source);
  expect(filter.error).toBeUndefined();
  return paths.filter(filter.matches);
}

describe("review file glob filter", () => {
  it("finds partial paths without requiring glob syntax or matching case", () => {
    expect(matching("NESTed/Say")).toEqual(["src/nested/say-hello.tsx"]);
    expect(matching("hello")).toHaveLength(4);
  });

  it("combines includes and exclusions", () => {
    expect(matching("*hello*, !*.html")).toEqual([
      "src/hello.ts",
      "src/nested/say-hello.tsx",
      ".github/hello.yml",
    ]);
  });

  it("applies a basename glob at any directory depth", () => {
    expect(matching("*.ts")).toEqual(["src/hello.ts", "src/world.ts"]);
  });

  it("treats exclusion-only input as all files minus matches", () => {
    expect(matching("!*.html")).toEqual([
      "src/hello.ts",
      "src/nested/say-hello.tsx",
      "src/world.ts",
      ".github/hello.yml",
    ]);
  });

  it("matches every file for an empty filter", () => {
    expect(matching("  ")).toEqual(paths);
  });

  it("reports an empty exclusion without hiding files", () => {
    const filter = createReviewFileFilter("!");
    expect(filter.error).toBe("Add a pattern after !");
    expect(paths.filter(filter.matches)).toEqual(paths);
  });
});
