import { sendReviewComments } from "@promi/client";
import type {
  ReviewComment,
  ReviewComparisonFile,
  ReviewDiffRequest,
  ReviewFileDiffRequest,
  ReviewMode,
} from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Columns2,
  Copy,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Rows2,
  Search,
  Send,
  X,
} from "lucide-react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { parseDiff, type FileData, type ViewType } from "react-diff-view";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { FolderPickerButton } from "../components/FolderPicker.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select.js";
import { useCanvas } from "./actions.js";
import { ReviewDiffFile, ReviewDiscussionList } from "./ReviewDiffFile.js";
import { FileTreeRow } from "./FileTree.js";
import { formatReviewCommentsForClipboard } from "./review-clipboard.js";
import { summarizeDiff } from "./review-diff.js";
import { buildReviewTree, type ReviewTreeDirectory } from "./review-tree.js";
import {
  reviewCommentsKey,
  reviewCommentsOptions,
  reviewComparisonOptions,
  reviewFileDiffOptions,
  reviewPullRequestOptions,
} from "./review-queries.js";
import type { CanvasConfig } from "./types.js";

export function ReviewCanvas({ config }: { config: CanvasConfig<"review"> }) {
  return <ReviewCanvasView key={config.repoPath} config={config} />;
}

function ReviewCanvasView({ config }: { config: CanvasConfig<"review"> }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const [repoPath, setRepoPath] = useState(config.repoPath.trim());
  const [mode, setMode] = useState<ReviewMode>("branch");
  const baseRef = "main";
  const [viewType, setViewType] = useState<ViewType>("unified");
  const [fileGlob, setFileGlob] = useState("");
  const [selectedFileKey, setSelectedFileKey] = useState<string>();
  const review = useRef<HTMLElement>(null);
  const treeToggle = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(false);
  const [treeOpen, setTreeOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const changedFilesVisible = compact ? drawerOpen : treeOpen;
  const setChangedFilesVisible = compact ? setDrawerOpen : setTreeOpen;
  useLayoutEffect(() => {
    const element = review.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width) return;
      const narrow = entry.contentRect.width < 480;
      setCompact(narrow);
      if (!narrow) setDrawerOpen(false);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const reviewLayoutId = useId();

  const request = reviewRequest(repoPath, mode, baseRef);
  const comparisonOptions = reviewComparisonOptions(connection, sessionId, request);
  const comparison = useQuery(comparisonOptions);
  const pullRequest = useQuery(reviewPullRequestOptions(
    connection,
    sessionId,
    repoPath || undefined,
  ));
  const tree = useMemo(
    () => buildReviewTree(comparison.data?.files ?? [], fileGlob),
    [comparison.data?.files, fileGlob],
  );
  const selectedFile = tree.matches.find((file) => file.id === selectedFileKey) ?? tree.matches[0];
  const fileRequest = reviewFileRequest(request, comparison.data?.revision, selectedFile?.id);
  const fileDiffOptions = reviewFileDiffOptions(connection, sessionId, fileRequest);
  const fileDiff = useQuery(fileDiffOptions);
  const parsed = useMemo(() => parsePatch(fileDiff.data?.patch), [fileDiff.data?.patch]);
  const parsedFile = parsed.files[0];
  const summary = useMemo(() => parsedFile && summarizeDiff(parsedFile), [parsedFile]);
  const commentsOptions = reviewCommentsOptions(
    connection,
    sessionId,
    comparison.data?.repoPath,
    comparison.data?.branch,
  );
  const comments = useQuery(commentsOptions);
  const draftComments = (comments.data ?? []).filter((comment) => comment.status === "draft");
  const changedPaths = new Set(comparison.data?.files.map((file) => file.path) ?? []);
  const orphanedComments = (comments.data ?? []).filter(
    (comment) => !changedPaths.has(comment.filePath),
  );

  const copyComments = useMutation({
    mutationFn: async (items: readonly ReviewComment[]) => {
      if (!comparison.data) throw new Error("Open a repository before copying comments");
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable");
      await navigator.clipboard.writeText(
        formatReviewCommentsForClipboard(comparison.data.repoPath, items),
      );
    },
  });

  const sendComments = useMutation({
    mutationFn: async (items: readonly ReviewComment[]) => {
      if (!connection || !comparison.data) throw new Error("Promi is not connected");
      return sendReviewComments(connection, sessionId, {
        repoPath: comparison.data.repoPath,
        branch: comparison.data.branch,
        ids: items.map((comment) => comment.id),
      });
    },
    onSuccess: () => {
      if (!connection || !comparison.data) return;
      void queryClient.invalidateQueries({
        queryKey: reviewCommentsKey(
          connection,
          sessionId,
          comparison.data.repoPath,
          comparison.data.branch,
        ),
      });
    },
  });

  const openRepository = (chosen: string): void => {
    const path = chosen.trim();
    if (path) {
      setRepoPath(path);
      setSelectedFileKey(undefined);
    }
  };

  const closeDrawer = () => {
    if (!drawerOpen) return;
    setDrawerOpen(false);
    treeToggle.current?.focus({ preventScroll: true });
  };

  const fileList = (
    <ReviewFileList
      tree={tree}
      fileGlob={fileGlob}
      selectedKey={selectedFile?.id ?? ""}
      comments={comments.data ?? []}
      onGlobChange={setFileGlob}
      onSelect={(id) => {
        setSelectedFileKey(id);
        closeDrawer();
      }}
    />
  );

  return (
    <section
      ref={review}
      className="canvas-review"
      data-semantic-id="review-canvas"
      aria-label="Review changes"
      onKeyDown={(event) => {
        if (drawerOpen && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          closeDrawer();
        }
      }}
    >
      <header className="review-controls" data-semantic-id="review-comparison-controls">
        <Button
          ref={treeToggle}
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={changedFilesVisible ? "Hide changed files" : "Show changed files"}
          title={changedFilesVisible ? "Hide changed files" : "Show changed files"}
          aria-pressed={changedFilesVisible}
          onClick={() => setChangedFilesVisible((visible) => !visible)}
        >
          {changedFilesVisible
            ? <PanelLeftClose aria-hidden="true" />
            : <PanelLeftOpen aria-hidden="true" />}
        </Button>
        <FolderPickerButton title="Choose a repository or worktree" chooseLabel="Review" startPath={repoPath || undefined}
          className={repoPath ? "review-repo-picker selected" : "review-repo-picker"} onChoose={openRepository}>
          <FolderGit2 aria-hidden="true" />
          <span className="review-repo-name">{repoPath.split(/[\\/]/).filter(Boolean).at(-1) || "Choose repository…"}</span>
        </FolderPickerButton>
        {repoPath ? <>
          {comparison.data ? (
            <span className="review-branch" title={comparison.data.branch}>
              <GitBranch aria-hidden="true" /><span>{comparison.data.branch}</span>
            </span>
          ) : null}
          <ModeSelect mode={mode} onChange={setMode} />
          {pullRequest.data?.pullRequest ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Open pull request on GitHub"
              title={`Open PR #${String(pullRequest.data.pullRequest.number)}: ${pullRequest.data.pullRequest.title}`}
              render={<a href={pullRequest.data.pullRequest.url} target="_blank" rel="noreferrer" />}
            >
              <GitPullRequest aria-hidden="true" />
            </Button>
          ) : null}
          <ViewToggle viewType={viewType} onChange={setViewType} />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh changes"
            title="Refresh changes"
            disabled={comparison.isFetching || fileDiff.isFetching}
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: comparisonOptions.queryKey });
              void queryClient.invalidateQueries({ queryKey: fileDiffOptions.queryKey });
            }}
          >
            <RefreshCw
              className={comparison.isFetching || fileDiff.isFetching ? "spin" : undefined}
              aria-hidden="true"
            />
          </Button>
        </> : null}
      </header>

      {!repoPath ? (
        <div className="review-empty">
          <FileCode2 aria-hidden="true" />
          <strong>Open a worktree to review its changes.</strong>
          <span>Choose a repository or worktree above.</span>
        </div>
      ) : null}
      {repoPath && comparison.isPending ? (
        <p className="canvas-file-state">Loading changed files…</p>
      ) : null}
      {comparison.error ? (
        <p className="canvas-file-state error">{errorMessage(comparison.error)}</p>
      ) : null}

      {comparison.data ? (
        comparison.data.files.length > 0 ? (
          <div className="review-workspace" data-semantic-id="review-workspace">
            {compact && drawerOpen ? (
              <div className="review-file-drawer">
                <button type="button" aria-label="Dismiss file list" onClick={closeDrawer} />
                {fileList}
              </div>
            ) : null}
            <Group orientation="horizontal">
              {!compact && treeOpen ? (
                <>
                  <Panel
                    id={`${reviewLayoutId}-files`}
                    className="review-files-panel"
                    defaultSize={204}
                    minSize={142}
                    maxSize={420}
                    groupResizeBehavior="preserve-pixel-size"
                  >
                    {fileList}
                  </Panel>
                  <Separator
                    id={`${reviewLayoutId}-separator`}
                    className="review-file-resize-handle"
                    data-semantic-id="review-file-resize-handle"
                    aria-label="Resize changed files"
                  />
                </>
              ) : null}
              <Panel
                id={`${reviewLayoutId}-diff`}
                className="review-diff-panel"
                minSize={230}
              >
                {!selectedFile ? (
                  <div className="review-empty compact">
                    <strong>No files match this filter.</strong>
                    <span>Change your search or clear the filter.</span>
                  </div>
                ) : fileDiff.isPending ? (
                  <p className="canvas-file-state">Loading {selectedFile.path}…</p>
                ) : fileDiff.error ? (
                  <p className="canvas-file-state error">{errorMessage(fileDiff.error)}</p>
                ) : parsed.error ? (
                  <p className="canvas-file-state error">{parsed.error}</p>
                ) : fileDiff.data && parsedFile && summary ? (
                  <main
                    className="review-file"
                    key={selectedFile.id}
                    data-semantic-id="review-file"
                    data-only-side={summary.oneSided ? (summary.additions ? "new" : "old") : undefined}
                  >
                    <ReviewFileHeading file={selectedFile} summary={summary} />
                    <div className="review-file-scroll">
                      <ReviewDiffFile
                        key={fileDiff.data.revision}
                        diff={fileDiff.data}
                        file={parsedFile}
                        comments={comments.data ?? []}
                        viewType={summary.oneSided ? "unified" : viewType}
                      />
                    </div>
                  </main>
                ) : (
                  <div className="review-empty compact">
                    <strong>No textual diff for this file.</strong>
                  </div>
                )}
              </Panel>
            </Group>
          </div>
        ) : (
          <div className="review-empty compact">
            <strong>No changes in this comparison.</strong>
          </div>
        )
      ) : null}

      {comparison.data && orphanedComments.length > 0 ? (
        <ReviewDiscussionList
          title="Discussions for files no longer in this comparison"
          description="These discussions remain available even though their files are not currently changed."
          comments={orphanedComments}
        />
      ) : null}

      {comparison.data && draftComments.length > 0 ? (
        <footer className="review-footer" data-semantic-id="review-draft-summary">
          <div>
            <strong>{draftComments.length} draft {draftComments.length === 1 ? "discussion" : "discussions"}</strong>
            {sendComments.error || copyComments.error ? (
              <span className="error">
                {errorMessage(sendComments.error ?? copyComments.error)}
              </span>
            ) : null}
          </div>
          <div className="review-footer-actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={copyComments.isPending}
              onClick={() => {
                sendComments.reset();
                copyComments.mutate(draftComments);
              }}
            >
              {copyComments.isSuccess ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copyComments.isPending ? "Copying…" : copyComments.isSuccess ? "Copied" : "Copy"}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={sendComments.isPending}
              onClick={() => {
                copyComments.reset();
                sendComments.mutate(draftComments);
              }}
            >
              <Send aria-hidden="true" />
              {sendComments.isPending ? "Sending…" : "Send to chat"}
            </Button>
          </div>
        </footer>
      ) : null}
    </section>
  );
}

function ModeSelect({ mode, onChange }: { mode: ReviewMode; onChange(mode: ReviewMode): void }) {
  const label = mode === "branch" ? "PR" : mode === "unstaged" ? "Unstaged" : "Last commit";
  return (
    <Select
      value={mode}
      onValueChange={(value) => {
        if (value === "branch" || value === "unstaged" || value === "last_commit") onChange(value);
      }}
    >
      <SelectTrigger size="sm" aria-label="Comparison mode">
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="branch">PR</SelectItem>
        <SelectItem value="unstaged">Unstaged</SelectItem>
        <SelectItem value="last_commit">Last commit</SelectItem>
      </SelectContent>
    </Select>
  );
}

function ViewToggle({ viewType, onChange }: { viewType: ViewType; onChange(value: ViewType): void }) {
  return (
    <div className="review-views" role="group" aria-label="Diff layout">
      {(["unified", "split"] as const).map((view) => {
        const label = view === "unified" ? "Unified" : "Split";
        const Icon = view === "unified" ? Rows2 : Columns2;
        return (
          <Button key={view} type="button" unstyled aria-label={label} title={`${label} diff`}
            aria-pressed={viewType === view} onClick={() => onChange(view)}>
            <Icon aria-hidden="true" /><span>{label}</span>
          </Button>
        );
      })}
    </div>
  );
}

const statusLabels = {
  added: "Added", modified: "Modified", deleted: "Deleted", renamed: "Renamed", copied: "Copied", type_changed: "Type changed",
} satisfies Record<ReviewComparisonFile["status"], string>;

function ReviewFileHeading({ file, summary }: {
  file: ReviewComparisonFile;
  summary: ReturnType<typeof summarizeDiff>;
}) {
  const start = file.path.lastIndexOf("/") + 1;
  const label = statusLabels[file.status];
  const title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
  return (
    <header className="review-file-heading" data-semantic-id="review-file-heading">
      <FileCode2 aria-hidden="true" />
      <span className="review-path" title={title}>
        {start > 0 ? <span>{file.path.slice(0, start)}</span> : null}
        <strong>{file.path.slice(start)}</strong>
      </span>
      <span className={`review-file-status ${file.status}`} title={label} aria-label={label}>
        {label[0]}<span>{label.slice(1)}</span>
      </span>
      <span className="review-counts" aria-label={`${summary.additions} additions, ${summary.deletions} deletions`}>
        <span>+{summary.additions}</span><span>−{summary.deletions}</span>
      </span>
    </header>
  );
}

function ReviewFileList({
  tree,
  fileGlob,
  selectedKey,
  comments,
  onGlobChange,
  onSelect,
}: {
  tree: ReturnType<typeof buildReviewTree>;
  fileGlob: string;
  selectedKey: string;
  comments: readonly ReviewComment[];
  onGlobChange(value: string): void;
  onSelect(key: string): void;
}) {
  const { root, matches, total, filterError } = tree;
  return (
    <aside className="review-file-list" aria-label="Changed files" data-semantic-id="review-file-list">
      <strong>Changed files <span>{fileGlob.trim() ? `${matches.length} / ` : ""}{total}</span></strong>
      <div className="review-file-filter" data-semantic-id="review-file-filter">
        <Search aria-hidden="true" />
        <Input
          type="search"
          value={fileGlob}
          aria-label="Search changed files"
          placeholder="Find files…"
          title="Search paths or use globs such as *.ts, !*.test.ts"
          spellCheck={false}
          onChange={(event) => onGlobChange(event.target.value)}
        />
        {fileGlob ? (
          <Button type="button" unstyled aria-label="Clear file search" onClick={() => onGlobChange("")}>
            <X aria-hidden="true" />
          </Button>
        ) : null}
        {filterError ? <span className="error">{filterError}</span> : null}
      </div>
      {!matches.length ? <p className="review-no-files">No matching files</p> : null}
      <div className="review-file-items" role="tree" aria-label="Changed files">
        {matches.length > 0 ? (
          <ReviewDirectoryNode
            key={`${root.path}:${fileGlob.trim()}`}
            directory={root}
            depth={0}
            selectedKey={selectedKey}
            comments={comments}
            onSelect={onSelect}
          />
        ) : null}
      </div>
    </aside>
  );
}

function ReviewDirectoryNode({
  directory,
  depth,
  selectedKey,
  comments,
  onSelect,
}: {
  directory: ReviewTreeDirectory;
  depth: number;
  selectedKey: string;
  comments: readonly ReviewComment[];
  onSelect(key: string): void;
}) {
  const [expanded, setExpanded] = useState(true);
  const childDepth = directory.name ? depth + 1 : depth;
  return (
    <div>
      {directory.name ? (
        <FileTreeRow
          name={directory.name}
          path={directory.path}
          depth={depth}
          kind="directory"
          expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        />
      ) : null}
      {expanded ? (
        <div role={directory.name ? "group" : undefined}>
          {directory.directories.map((child) => (
            <ReviewDirectoryNode
              key={child.path}
              directory={child}
              depth={childDepth}
              selectedKey={selectedKey}
              comments={comments}
              onSelect={onSelect}
            />
          ))}
          {directory.files.map(({ name, file, parentPath }) => {
            const count = comments.filter(
              (comment) => comment.filePath === file.path && comment.status !== "resolved",
            ).length;
            return (
              <FileTreeRow
                key={file.id}
                name={parentPath ? (
                  <span className="review-search-hit">
                    <span>{name}</span>
                    <span><bdi>{parentPath}</bdi></span>
                  </span>
                ) : name}
                path={file.path}
                depth={childDepth}
                kind="file"
                active={file.id === selectedKey}
                suffix={<>
                  {count > 0 ? <small>{count}</small> : null}
                  <span className={`review-file-status ${file.status}`} title={statusLabels[file.status]}>
                    {statusLabels[file.status][0]}
                  </span>
                </>}
                onClick={() => onSelect(file.id)}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function reviewRequest(
  repoPath: string,
  mode: ReviewMode,
  baseRef: string,
): ReviewDiffRequest | undefined {
  if (!repoPath) return undefined;
  if (mode === "branch") {
    const trimmedBase = baseRef.trim();
    return trimmedBase ? { repoPath, mode, baseRef: trimmedBase } : undefined;
  }
  return { repoPath, mode };
}

function reviewFileRequest(
  request: ReviewDiffRequest | undefined,
  comparisonRevision: string | undefined,
  fileId: string | undefined,
): ReviewFileDiffRequest | undefined {
  if (!request || !comparisonRevision || !fileId) return undefined;
  return { ...request, comparisonRevision, fileId };
}

function parsePatch(patch: string | undefined): { files: FileData[]; error?: string } {
  if (patch === undefined || patch === "") return { files: [] };
  try {
    return { files: parseDiff(patch, { nearbySequences: "zip" }) };
  } catch (error) {
    return { files: [], error: errorMessage(error) };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to load this review";
}
