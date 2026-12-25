import { describe, expect, it } from "vitest";

import { formatReviewSetMessage } from "../src/features/review/set.js";

describe("review set message", () => {
  it("emits a standalone machine-readable reference instead of an artifact path", () => {
    const message = formatReviewSetMessage({
      id: "00000000-0000-4000-8000-000000000123",
      databasePath: "/home/user/.promi/state/reviews.sqlite",
      threadIds: ["00000000-0000-4000-8000-000000000456"],
      createdAt: 1,
    }, '/home/user/Project "A&B"');

    expect(message).toBe('<promi:review-set path="/home/user/.promi/state/reviews.sqlite" set="00000000-0000-4000-8000-000000000123" count="1" repo="/home/user/Project &quot;A&amp;B&quot;">Check this review set for the comments I added.</promi:review-set>');
    expect(message).not.toContain(".agents/artifacts");
  });
});
