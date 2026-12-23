import type { ChangeData } from "react-diff-view";
import { describe, expect, it } from "vitest";

import { commentSideForGutter, isCommentGutter } from "./ReviewDiffFile.js";

const normal = { type: "normal" } as ChangeData;
const insert = { type: "insert" } as ChangeData;
const deletion = { type: "delete" } as ChangeData;

describe("unified review comment gutters", () => {
  it("shows one comment affordance on the meaningful side of each row", () => {
    expect(isCommentGutter(normal, "old", "unified")).toBe(false);
    expect(isCommentGutter(normal, "new", "unified")).toBe(true);
    expect(isCommentGutter(insert, "old", "unified")).toBe(false);
    expect(isCommentGutter(insert, "new", "unified")).toBe(true);
    expect(isCommentGutter(deletion, "old", "unified")).toBe(true);
    expect(isCommentGutter(deletion, "new", "unified")).toBe(false);
  });

  it("derives the anchor because unified click events omit the gutter side", () => {
    expect(commentSideForGutter(normal, undefined, "unified")).toBe("new");
    expect(commentSideForGutter(insert, undefined, "unified")).toBe("new");
    expect(commentSideForGutter(deletion, undefined, "unified")).toBe("old");
  });

  it("keeps both sides commentable in split view", () => {
    expect(isCommentGutter(normal, "old", "split")).toBe(true);
    expect(isCommentGutter(normal, "new", "split")).toBe(true);
    expect(commentSideForGutter(normal, "old", "split")).toBe("old");
    expect(commentSideForGutter(normal, "new", "split")).toBe("new");
  });
});
