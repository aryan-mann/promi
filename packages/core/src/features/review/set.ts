import type { ReviewSet } from "@promi/protocol";

/** Format the durable user-turn reference consumed by the XML renderer and the model. */
export function formatReviewSetMessage(set: ReviewSet): string {
  const path = escapeXmlAttribute(set.databasePath);
  const id = escapeXmlAttribute(set.id);
  return `Check this review set for the comments I added.\n\n<promi:review-set path="${path}" set="${id}">Reviews</promi:review-set>`;
}

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
