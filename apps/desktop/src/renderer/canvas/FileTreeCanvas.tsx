import {
  deleteSessionFile,
  listSessionFiles,
  modifyChatTrustedDirectories,
  renameSessionFile,
} from "@promi/client";
import type { CanvasFileEntry } from "@promi/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FolderSearch,
  GitCompareArrows,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useState, type FormEvent, type ReactElement } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../components/ui/context-menu.js";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import { FolderPickerButton } from "../components/FolderPicker.js";
import { useCanvas } from "./actions.js";
import { fileListOptions, sessionFilesKey } from "./file-queries.js";
import { FileTreeRow, FileTreeState } from "./FileTree.js";
import { canvasRequest, type CanvasConfig } from "./types.js";
import { CanvasContentHead } from "./CanvasContentHead.js";

export function FileTreeCanvas({ config }: { config: CanvasConfig<"file_tree"> }) {
  if (config.path === "") return <FileTreeSetup config={config} />;
  return <FileTreeBrowser config={config} />;
}

function FileTreeBrowser({ config }: { config: CanvasConfig<"file_tree"> }) {
  const connection = useCoreConnection();
  const canvas = useCanvas();
  const { sessionId } = canvas;
  const queryClient = useQueryClient();
  const roots = useQuery(fileListOptions(connection, sessionId, config.path));
  const workspace = config.path === undefined;

  return (
    <section
      className="canvas-tree"
      data-semantic-id={workspace ? "workspace-file-browser" : "folder-file-browser"}
      aria-label={workspace ? "Workspace" : "Files"}
    >
      <CanvasContentHead title={(
          <div>
            <span title={config.path}>{workspace ? "Workspace" : config.path}</span>
          </div>
        )}>
        {workspace ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Choose another folder"
            title="Choose another folder"
            data-semantic-id="choose-another-folder"
            onClick={() => canvas.replace(
              canvasRequest("file_tree", config),
              canvasRequest("file_tree", { path: "" }),
            )}
          >
            <FolderSearch />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh files"
          title="Refresh files"
          disabled={!connection || roots.isFetching}
          onClick={() => {
            if (!connection) return;
            void queryClient.invalidateQueries({
              queryKey: sessionFilesKey(connection, sessionId),
            });
          }}
        >
          <RefreshCw className={roots.isFetching ? "spin" : undefined} />
        </Button>
      </CanvasContentHead>
      <div className="canvas-tree-scroll" role="tree" aria-label="Readable files">
        {roots.isPending ? <FileTreeState>Loading files…</FileTreeState> : null}
        {roots.error ? <FileTreeState tone="error">{errorMessage(roots.error)}</FileTreeState> : null}
        {roots.data?.entries.length === 0 ? (
          <FileTreeState>{workspace ? "The workspace is empty." : "This folder is empty."}</FileTreeState>
        ) : null}
        {roots.data?.entries.map((entry) =>
          entry.kind === "directory" ? (
            <DirectoryNode key={entry.path} entry={entry} depth={0} />
          ) : (
            <FileNode key={entry.path} entry={entry} depth={0} />
          ),
        )}
      </div>
    </section>
  );
}

function FileTreeSetup({ config }: { config: CanvasConfig<"file_tree"> }) {
  const connection = useCoreConnection();
  const canvas = useCanvas();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();

  const openFolder = async (chosen: string): Promise<void> => {
    const requestedPath = chosen.trim();
    if (!connection || !requestedPath || opening) return;
    setOpening(true);
    setError(undefined);
    try {
      // A folder macOS is asking permission for (on the Mac itself) would otherwise never answer.
      const list = () => listSessionFiles(connection, canvas.sessionId, requestedPath, AbortSignal.timeout(8_000))
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === "TimeoutError") {
            throw new Error("That folder didn't open. If the Mac running Promi is asking for permission to see it, allow it there and try again.");
          }
          throw cause;
        });
      let listing;
      try {
        listing = await list();
      } catch (cause) {
        if (cause instanceof Error && cause.message.startsWith("That folder didn't open")) throw cause;
        await modifyChatTrustedDirectories(connection, canvas.sessionId, {
          add: [{ path: requestedPath, access: "read" }],
        });
        listing = await list();
      }
      if (!listing.path) throw new Error("Path is not a folder");
      canvas.replace(
        canvasRequest("file_tree", config),
        canvasRequest("file_tree", { path: listing.path }),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setOpening(false);
    }
  };

  return (
    <section
      className="canvas-tree"
      data-semantic-id="folder-browser-setup"
      aria-label="Open files"
    >
      <header className="canvas-content-head canvas-files-setup-head">
        <FolderPickerButton title="Open a folder" chooseLabel="Open" disabled={!connection || opening}
          label={opening ? "Opening…" : "Choose folder…"} onChoose={(chosen) => void openFolder(chosen)} />
      </header>
      <div className="canvas-tree-scroll">
        <FileTreeState>Choose a folder to browse its files in this chat.</FileTreeState>
        {error ? <FileTreeState tone="error">{error}</FileTreeState> : null}
      </div>
    </section>
  );
}

function DirectoryNode({ entry, depth }: { entry: CanvasFileEntry; depth: number }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div>
      <FileTreeItemMenu
        entry={entry}
        mutable={depth > 0}
        trigger={
          <FileTreeRow
            name={entry.name}
            path={entry.path}
            depth={depth}
            kind="directory"
            expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          />
        }
      />
      {expanded ? <DirectoryChildren path={entry.path} depth={depth + 1} /> : null}
    </div>
  );
}

function DirectoryChildren({ path, depth }: { path: string; depth: number }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const contents = useQuery(fileListOptions(connection, sessionId, path));
  if (contents.isPending) return <FileTreeState depth={depth}>Loading…</FileTreeState>;
  if (contents.error) {
    return <FileTreeState depth={depth} tone="error">{errorMessage(contents.error)}</FileTreeState>;
  }
  if (!contents.data || contents.data.entries.length === 0) {
    return <FileTreeState depth={depth}>Empty folder</FileTreeState>;
  }
  return (
    <div role="group">
      {contents.data.entries.map((entry) =>
        entry.kind === "directory" ? (
          <DirectoryNode key={entry.path} entry={entry} depth={depth} />
        ) : (
          <FileNode key={entry.path} entry={entry} depth={depth} />
        ),
      )}
      {contents.data.truncated ? (
        <FileTreeState depth={depth}>Only the first 500 items are shown.</FileTreeState>
      ) : null}
    </div>
  );
}

function FileNode({ entry, depth }: { entry: CanvasFileEntry; depth: number }) {
  const canvas = useCanvas();
  return (
    <FileTreeItemMenu
      entry={entry}
      mutable={depth > 0}
      trigger={
        <FileTreeRow
          name={entry.name}
          path={entry.path}
          depth={depth}
          kind="file"
          onClick={() => canvas.open(canvasRequest("file", { path: entry.path }))}
        />
      }
    />
  );
}

function FileTreeItemMenu({
  entry,
  mutable,
  trigger,
}: {
  entry: CanvasFileEntry;
  mutable: boolean;
  trigger: ReactElement;
}) {
  const connection = useCoreConnection();
  const canvas = useCanvas();
  const { sessionId } = canvas;
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<"rename" | "delete">();
  const [name, setName] = useState(entry.name);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const noun = entry.kind === "directory" ? "folder" : "file";

  const closeDialog = (): void => {
    if (saving) return;
    setDialog(undefined);
    setError(undefined);
  };
  const refreshFiles = async (): Promise<void> => {
    if (!connection) return;
    await queryClient.invalidateQueries({
      queryKey: sessionFilesKey(connection, sessionId),
    });
  };
  const submitRename = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const nextName = name.trim();
    if (!connection || !nextName || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await renameSessionFile(connection, sessionId, entry.path, nextName);
      await refreshFiles();
      setDialog(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const submitDelete = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!connection || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await deleteSessionFile(connection, sessionId, entry.path);
      await refreshFiles();
      setDialog(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger render={trigger} />
        <ContextMenuContent>
          {entry.kind === "directory" ? (
            <>
              <ContextMenuItem
                onClick={() => canvas.open(canvasRequest("review", { repoPath: entry.path }))}
              >
                <GitCompareArrows />
                Review changes
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          ) : null}
          <ContextMenuItem
            disabled={!connection || !mutable}
            title={mutable ? "Rename" : "Top-level folders cannot be renamed"}
            onClick={() => {
              setName(entry.name);
              setError(undefined);
              setDialog("rename");
            }}
          >
            <Pencil />
            Rename…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            disabled={!connection || !mutable}
            title={mutable ? "Delete" : "Top-level folders cannot be deleted"}
            onClick={() => {
              setError(undefined);
              setDialog("delete");
            }}
          >
            <Trash2 />
            Delete…
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {dialog ? (
        <Dialog open onOpenChange={(open) => !open && closeDialog()}>
          <DialogContent className="edit-chat-dialog" showCloseButton={false}>
            <form onSubmit={dialog === "rename" ? submitRename : submitDelete}>
              <DialogTitle>
                {dialog === "rename" ? `Rename ${noun}` : `Delete ${noun}?`}
              </DialogTitle>
              {dialog === "rename" ? (
                <>
                  <DialogDescription>Enter a new name for “{entry.name}”.</DialogDescription>
                  <Input
                    autoFocus
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={255}
                    aria-label={`New ${noun} name`}
                  />
                </>
              ) : (
                <DialogDescription>
                  “{entry.name}”{entry.kind === "directory" ? " and everything inside it" : ""}
                  {" will be permanently deleted."}
                </DialogDescription>
              )}
              {error ? <p className="canvas-file-action-error">{error}</p> : null}
              <div className="dialog-actions">
                <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
                  Cancel
                </DialogClose>
                <Button
                  type="submit"
                  variant={dialog === "delete" ? "destructive" : "default"}
                  disabled={saving || (dialog === "rename" && name.trim().length === 0)}
                >
                  {dialog === "delete" ? <Trash2 /> : null}
                  {saving ? "Saving…" : dialog === "rename" ? "Rename" : "Delete"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to load files";
}
