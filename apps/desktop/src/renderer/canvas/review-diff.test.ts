// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Diff, parseDiff } from "react-diff-view";
import { expect, it } from "vitest";

import { reviewTokens, summarizeDiff } from "./review-diff.js";

function patch(body: string) {
  const [file] = parseDiff(`diff --git a/file.ts b/file.ts
--- a/file.ts
+++ b/file.ts
${body}
`, { nearbySequences: "zip" });
  if (!file) throw new Error("Expected a parsed patch");
  return file;
}

it("keeps exact code when combining syntax and inline edits on both sides", () => {
  const file = patch(`@@ -25,2 +25,2 @@
-const label = "<before>";
+const label = "<after>";
 export { label };`);
  expect(summarizeDiff(file)).toEqual({ additions: 1, deletions: 1, oneSided: false });
  const tokens = reviewTokens(file, "file.ts");
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(createElement(Diff, {
    diffType: file.type, hunks: file.hunks, viewType: "unified", tokens,
  }));
  for (const [side, label] of [["delete", "before"], ["insert", "after"]]) {
    const cell = container.querySelector(`.diff-code-${side}`);
    expect(cell?.textContent).toBe(`const label = "<${label}>";`);
    expect(cell?.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(cell?.querySelector(".diff-code-edit")).toBeTruthy();
  }
});

it("uses the whole width only when the opposite side is empty", () => {
  expect(summarizeDiff(patch("@@ -0,0 +1,2 @@\n+one\n+two"))).toEqual({
    additions: 2, deletions: 0, oneSided: true,
  });
  expect(summarizeDiff(patch("@@ -1 +0,0 @@\n-old")).oneSided).toBe(true);
  expect(summarizeDiff(patch("@@ -1 +1,2 @@\n context\n+new")).oneSided).toBe(false);
});

it("skips expensive tokenization for a sparse patch at a high line number", () => {
  const file = patch("@@ -90000 +90000 @@\n-old\n+new");
  expect(reviewTokens(file, "file.ts")).toBeNull();
  expect(summarizeDiff(file).additions).toBe(1);
});
