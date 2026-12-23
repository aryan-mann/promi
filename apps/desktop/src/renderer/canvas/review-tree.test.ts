import type { ReviewComparisonFile } from "@promi/protocol";
import { expect, it } from "vitest";
import { buildReviewTree } from "./review-tree.js";

function files(...paths: string[]): ReviewComparisonFile[] {
  return paths.map((path, i) => ({
    path, id: String(i).padStart(64, "0"), status: "modified", untracked: false, oldPath: null,
  }));
}

it("roots at the closest shared directory when the search is empty", () => {
  const changed = files("app/src/ui/tools/main.ts", "app/src/ui/base/main.ts", "app/src/ui/styles.css");
  const { root } = buildReviewTree(changed, "");
  expect(root.name).toBe("ui");
  expect(root.path).toBe("app/src/ui");
  expect(root.directories.map(d => d.path)).toEqual(["app/src/ui/base", "app/src/ui/tools"]);
  expect(root.files[0]?.name).toBe("styles.css");

  expect(buildReviewTree(changed, "  ").root).toEqual(root);
});

it("flattens matches with distinct paths and keeps the original file identities", () => {
  const changed = files("app/src/ui/tools/main.ts", "app/src/ui/base/main.ts", "main.ts");
  const { root } = buildReviewTree(changed, "MAIN");
  expect(root.name).toBe("");
  expect(root.directories).toEqual([]);
  expect(root.files.map(f => f.name)).toEqual(["main.ts", "main.ts", "main.ts"]);
  expect(root.files.map(f => f.parentPath)).toEqual(["app/src/ui/tools", "app/src/ui/base", "."]);
  root.files.forEach(({ file }, i) => expect(file).toBe(changed[i]));

  const filtered = buildReviewTree(changed, "SRC/UI/tools");
  expect(filtered.root.directories).toEqual([]);
  expect(filtered.matches).toEqual([changed[0]]);
  expect(buildReviewTree(changed, "*.ts, !**/tools/**").matches).toEqual(changed.slice(1));
  expect(buildReviewTree(changed, "missing").root.files).toEqual([]);
});

it("keeps sibling branches and repository-root files, even with similar directory names", () => {
  const changed = files("lib/a.ts", "library/b.ts", "index.ts");
  for (const list of [changed, changed.slice(0, 2)]) {
    const { root } = buildReviewTree(list, "");
    expect(root.path).toBe("");
    expect(root.directories.map(d => d.name)).toEqual(["lib", "library"]);
  }
  expect(buildReviewTree(changed, "").root.files[0]?.name).toBe("index.ts");
  expect(buildReviewTree(files("README.md", "src/README.md"), "").root.path).toBe("");
});

it("uses the parent of a single file and handles root-only and empty comparisons", () => {
  const single = buildReviewTree(files("a/b/c/main.ts"), "");
  expect(single.root.path).toBe("a/b/c");
  expect(single.root.files[0]?.name).toBe("main.ts");
  expect(buildReviewTree(files("a.ts"), "").root.path).toBe("");
  expect(buildReviewTree([], "").matches).toEqual([]);
});
