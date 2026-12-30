import { designCommentsHttp, reviewHttp as review } from "@promi/protocol";
import type { HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

class ReviewNotFound extends Error {}
const commentStatus = (error: unknown) => error instanceof ReviewNotFound ? 404 : 400;

/** Local file-scoped design comments and repository-scoped Git reviews. */
export function handleReviewRoutes(context: HttpRouteContext): boolean {
  const { service } = context.options;
  const run = jsonRoute(context);
  return run(designCommentsHttp, 400, (input, id) => service.designComments(id, input))
    || run(review.pullRequest, 400, (input, id) => service.getReviewPullRequest(id, input))
    || run(review.fileDiff, 400, (input, id) => service.getReviewFileDiff(id, input))
    || run(review.comparison, 400, (input, id) => service.getReviewComparison(id, input))
    || run(review.list, 400, ({ repoPath, branch }, id) => service.listReviewComments(id, repoPath, branch))
    || run(review.send, 400, (input, id) => service.sendReviewComments(id, input))
    || run(review.create, 400, (input, id) => service.createReviewComment(id, input))
    || run(review.export, 400, (input, id) => service.exportReviewComments(id, input))
    || run(review.status, 400, ({ ids, status }, id) => service.updateReviewCommentStatuses(id, ids, status))
    || run(review.reply, commentStatus, (input, id, commentId) => {
      const comment = service.createReviewReply(id, commentId, input);
      if (!comment) throw new ReviewNotFound("Review discussion not found");
      return comment;
    })
    || run(review.update, commentStatus, (input, id, commentId) => {
      const comment = service.updateReviewComment(id, commentId, input);
      if (!comment) throw new ReviewNotFound("Review comment not found");
      return comment;
    })
    || run(review.delete, commentStatus, (_, id, commentId) => {
      if (!service.deleteReviewComment(id, commentId)) throw new ReviewNotFound("Review comment not found");
    });
}
