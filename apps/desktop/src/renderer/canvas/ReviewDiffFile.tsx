import {
  createReviewComment,
  createReviewReply,
  deleteReviewComment,
  updateReviewComment,
} from "@promi/client";
import type { ReviewComment, ReviewDiff } from "@promi/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, MessageSquarePlus, Reply, Trash2 } from "lucide-react";
import {
  Decoration,
  Diff,
  Hunk,
  getChangeKey,
  type ChangeData,
  type FileData,
  type GutterOptions,
  type ViewType,
} from "react-diff-view";
import { Fragment, useCallback, useMemo, useState, type FormEvent, type ReactNode } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { Textarea } from "../components/ui/textarea.js";
import { useCanvas } from "./actions.js";
import { reviewTokens } from "./review-diff.js";
import { reviewCommentsKey } from "./review-queries.js";

interface CommentTarget {
  change: ChangeData;
  changeKey: string;
  side: "old" | "new";
  line: number;
}

export function ReviewDiffFile({
  diff,
  file,
  comments,
  viewType,
}: {
  diff: ReviewDiff;
  file: FileData;
  comments: readonly ReviewComment[];
  viewType: ViewType;
}) {
  const [target, setTarget] = useState<CommentTarget>();
  const filePath = reviewFilePath(file);
  const tokens = useMemo(() => reviewTokens(file, diff.file.path), [file, diff.file.path]);
  const fileComments = comments.filter((comment) => comment.filePath === filePath);
  const currentComments = fileComments.filter(
    (comment) => comment.snapshotRevision === diff.revision,
  );
  const unattachedComments = fileComments.filter(
    (comment) =>
      comment.snapshotRevision !== diff.revision || findCommentChangeKey(file, comment) === undefined,
  );
  const clearTarget = useCallback(() => setTarget(undefined), []);
  const widgets = useMemo(
    () => commentWidgets(file, currentComments, target, diff, clearTarget),
    [clearTarget, currentComments, diff, file, target],
  );

  if (file.isBinary || file.hunks.length === 0) {
    return (
      <div className="review-diff-table" data-semantic-id="review-file-diff">
        <p className="review-diff-state">
          {file.isBinary ? "Binary changes cannot be displayed." : "No text changes to display."}
        </p>
        {fileComments.length > 0 ? (
          <ReviewDiscussionList
            title="Unplaced discussions"
            description="These discussions remain available even though this file has no visible lines."
            comments={fileComments}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="review-diff-table" data-semantic-id="review-file-diff">
      <Diff
        diffType={file.type}
        hunks={file.hunks}
        viewType={viewType}
        tokens={tokens}
        widgets={widgets}
        optimizeSelection={viewType === "split"}
        renderGutter={(options) => <ReviewGutter options={options} viewType={viewType} />}
        gutterEvents={{
          onClick: ({ change, side }) => {
            if (!change) return;
            const commentSide = commentSideForGutter(change, side, viewType);
            if (!commentSide) return;
            const location = changeLocation(change, commentSide);
            setTarget({
              change,
              changeKey: getChangeKey(change),
              ...location,
            });
          },
        }}
      >
        {(hunks) => hunks.map((hunk, index) => {
          const previous = hunks[index - 1];
          const skipped = hunk.oldStart - (previous ? previous.oldStart + previous.oldLines : 1);
          return <Fragment key={`${hunk.oldStart}-${hunk.newStart}`}>
            {skipped > 0 ? (
              <Decoration className="review-hunk-gap">
                <span>{skipped} unchanged {skipped === 1 ? "line" : "lines"}</span>
              </Decoration>
            ) : null}
            <Hunk hunk={hunk} />
          </Fragment>;
        })}
      </Diff>
      {unattachedComments.length > 0 ? (
        <ReviewDiscussionList
          title="Outdated or unplaced discussions"
          description="These discussions refer to an earlier version or a line that is no longer shown."
          comments={unattachedComments}
        />
      ) : null}
    </div>
  );
}

function ReviewGutter({ options, viewType }: { options: GutterOptions; viewType: ViewType }) {
  const commentable = isCommentGutter(options.change, options.side, viewType);
  return (
    <span className="review-diff-gutter" title={commentable ? "Comment on this line" : undefined}>
      {commentable ? <MessageSquarePlus aria-hidden="true" /> : null}
      <span>{options.renderDefault()}</span>
    </span>
  );
}

export function isCommentGutter(
  change: ChangeData,
  side: "old" | "new" | undefined,
  viewType: ViewType,
): boolean {
  if (viewType === "split") return true;
  if (change.type === "delete") return side === "old";
  return side === "new";
}

export function commentSideForGutter(
  change: ChangeData,
  side: "old" | "new" | undefined,
  viewType: ViewType,
): "old" | "new" | undefined {
  // react-diff-view omits `side` from unified gutter events even though it supplies the side to
  // renderGutter. Derive the one meaningful comment anchor from the change itself in that mode.
  if (viewType === "unified") return change.type === "delete" ? "old" : "new";
  return side;
}

function commentWidgets(
  file: FileData,
  comments: readonly ReviewComment[],
  target: CommentTarget | undefined,
  diff: ReviewDiff,
  clearTarget: () => void,
): Record<string, ReactNode> {
  const groups = new Map<string, ReviewComment[]>();
  for (const comment of comments) {
    const key = findCommentChangeKey(file, comment);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(comment);
    groups.set(key, group);
  }
  if (target && !groups.has(target.changeKey)) groups.set(target.changeKey, []);

  return Object.fromEntries(
    [...groups].map(([changeKey, group]) => [
      changeKey,
      <div key={changeKey} className="review-line-thread" data-semantic-id="review-line-thread">
        {group.map((comment) => <ReviewCommentCard key={comment.id} comment={comment} />)}
        {target?.changeKey === changeKey ? (
          <ReviewCommentEditor
            key={`${target.side}:${String(target.line)}`}
            diff={diff}
            filePath={reviewFilePath(file)}
            target={target}
            onClose={clearTarget}
          />
        ) : null}
      </div>,
    ]),
  );
}

function ReviewCommentEditor({
  diff,
  filePath,
  target,
  onClose,
}: {
  diff: ReviewDiff;
  filePath: string;
  target: CommentTarget;
  onClose(): void;
}) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const mutation = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return createReviewComment(connection, sessionId, {
        repoPath: diff.repoPath,
        branch: diff.branch,
        filePath,
        side: target.side,
        lineStart: target.line,
        lineEnd: target.line,
        quote: cleanChangeContent(target.change.content),
        body,
        snapshotRevision: diff.revision,
      });
    },
    onSuccess: () => {
      if (!connection) return;
      onClose();
      void queryClient.invalidateQueries({
        queryKey: reviewCommentsKey(connection, sessionId, diff.repoPath, diff.branch),
      });
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (body.trim() && !mutation.isPending) mutation.mutate();
  };

  return (
    <form className="review-comment-editor" onSubmit={submit}>
      <Textarea
        autoFocus
        value={body}
        placeholder={`Start a discussion on ${target.side} line ${String(target.line)}`}
        aria-label="Review discussion"
        maxLength={10_000}
        onChange={(event) => setBody(event.target.value)}
      />
      {mutation.error ? <p className="review-comment-error">{errorMessage(mutation.error)}</p> : null}
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={mutation.isPending}
          onClick={onClose}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!body.trim() || mutation.isPending}>
          {mutation.isPending ? "Saving…" : "Start discussion"}
        </Button>
      </div>
    </form>
  );
}

export function ReviewDiscussionList({
  title,
  description,
  comments,
}: {
  title: string;
  description: string;
  comments: readonly ReviewComment[];
}) {
  return (
    <section className="review-unattached" data-semantic-id="review-unattached-discussions">
      <strong>{title}</strong>
      <span>{description}</span>
      {comments.map((comment) => <ReviewCommentCard key={comment.id} comment={comment} />)}
    </section>
  );
}

function ReviewCommentCard({ comment }: { comment: ReviewComment }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const [replying, setReplying] = useState(false);
  const invalidate = (): void => {
    if (!connection) return;
    void queryClient.invalidateQueries({
      queryKey: reviewCommentsKey(connection, sessionId, comment.repoPath, comment.branch),
    });
  };
  const resolveComment = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return updateReviewComment(connection, sessionId, comment.id, {
        status: comment.status === "resolved" ? "draft" : "resolved",
      });
    },
    onSuccess: invalidate,
  });
  const removeComment = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      await deleteReviewComment(connection, sessionId, comment.id);
    },
    onSuccess: invalidate,
  });

  return (
    <article className={`review-comment ${comment.status}`}>
      <div className="review-comment-meta">
        <div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={comment.status === "resolved" ? "Reopen discussion" : "Resolve discussion"}
            title={comment.status === "resolved" ? "Reopen" : "Resolve"}
            disabled={resolveComment.isPending || removeComment.isPending}
            onClick={() => resolveComment.mutate()}
          >
            <Check aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Delete discussion"
            title="Delete discussion"
            disabled={resolveComment.isPending || removeComment.isPending}
            onClick={() => removeComment.mutate()}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="review-thread-messages">
        {comment.messages.map((message) => (
          <div
            key={message.id}
            className={`review-thread-message ${message.authorKind}`}
            data-semantic-id="review-thread-message"
          >
            <p>
              <strong>
                {message.authorLabel ?? (message.authorKind === "assistant" ? "Promi" : "You")}:
              </strong>{" "}
              {message.body}
            </p>
            {message.authorKind === "assistant" ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="review-message-reply"
                aria-label="Reply to Promi"
                onClick={() => setReplying(true)}
              >
                <Reply aria-hidden="true" />
                Reply
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      {replying ? (
        <ReviewReplyEditor comment={comment} onClose={() => setReplying(false)} />
      ) : null}
      {resolveComment.error || removeComment.error ? (
        <p className="review-comment-error">
          {errorMessage(resolveComment.error ?? removeComment.error)}
        </p>
      ) : null}
    </article>
  );
}

function ReviewReplyEditor({
  comment,
  onClose,
}: {
  comment: ReviewComment;
  onClose(): void;
}) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const mutation = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return createReviewReply(connection, sessionId, comment.id, { body });
    },
    onSuccess: () => {
      if (!connection) return;
      onClose();
      void queryClient.invalidateQueries({
        queryKey: reviewCommentsKey(
          connection,
          sessionId,
          comment.repoPath,
          comment.branch,
        ),
      });
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (body.trim() && !mutation.isPending) mutation.mutate();
  };
  return (
    <form className="review-comment-editor review-reply-editor" onSubmit={submit}>
      <Textarea
        autoFocus
        value={body}
        placeholder="Reply to this discussion"
        aria-label="Review reply"
        maxLength={10_000}
        onChange={(event) => setBody(event.target.value)}
      />
      {mutation.error ? <p className="review-comment-error">{errorMessage(mutation.error)}</p> : null}
      <div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!body.trim() || mutation.isPending}>
          {mutation.isPending ? "Saving…" : "Reply"}
        </Button>
      </div>
    </form>
  );
}

export function reviewFilePath(file: FileData): string {
  return file.type === "delete" ? file.oldPath : file.newPath;
}

export function reviewFileKey(file: FileData): string {
  return `${file.oldRevision}:${file.newRevision}:${file.oldPath}:${file.newPath}`;
}

function findCommentChangeKey(file: FileData, comment: ReviewComment): string | undefined {
  for (const hunk of file.hunks) {
    for (const change of hunk.changes) {
      const locations = changeLocations(change);
      if (locations.some((location) =>
        location.side === comment.side && location.line === comment.lineStart)) {
        return getChangeKey(change);
      }
    }
  }
  return undefined;
}

function changeLocation(
  change: ChangeData,
  requestedSide: "old" | "new" | undefined,
): { side: "old" | "new"; line: number } {
  if (change.type === "insert") return { side: "new", line: change.lineNumber };
  if (change.type === "delete") return { side: "old", line: change.lineNumber };
  return requestedSide === "old"
    ? { side: "old", line: change.oldLineNumber }
    : { side: "new", line: change.newLineNumber };
}

function changeLocations(change: ChangeData): readonly { side: "old" | "new"; line: number }[] {
  if (change.type === "insert") return [{ side: "new", line: change.lineNumber }];
  if (change.type === "delete") return [{ side: "old", line: change.lineNumber }];
  return [
    { side: "old", line: change.oldLineNumber },
    { side: "new", line: change.newLineNumber },
  ];
}

function cleanChangeContent(content: string): string {
  return /^[+\- ]/.test(content) ? content.slice(1) : content;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to update review discussion";
}
