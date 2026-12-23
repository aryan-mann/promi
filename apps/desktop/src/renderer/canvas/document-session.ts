import { writeSessionFile } from "@promi/client";
import { canvasFileLimits, type CanvasTextFileContent, type CoreConnection } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { useCanvas } from "./actions.js";
import { documentDraftKey, documentDrafts, type DocumentEdit, type DocumentKind } from "./document-drafts.js";
import { fileContentOptions, sessionFilesKey } from "./file-queries.js";

export type DocumentWriter = (
  connection: CoreConnection,
  sessionId: string,
  file: CanvasTextFileContent,
  edit: DocumentEdit,
) => Promise<CanvasTextFileContent>;

const writeText: DocumentWriter = (connection, sessionId, file, edit) =>
  writeSessionFile(connection, sessionId, { path: file.path, content: edit.content, revision: edit.baseRevision });

export type DocumentSession = ReturnType<typeof useDocumentSession>;

/** The query owns the disk version. Only an edit pins a base, and changing views never rebases it. */
export function useDocumentSession(
  initial: CanvasTextFileContent,
  kind: DocumentKind,
  queryPath = initial.path,
  write: DocumentWriter = writeText,
) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const options = fileContentOptions(connection, sessionId, queryPath);
  // FileCanvas owns fetching. Observe its cache directly so clearing a draft on save cannot
  // briefly re-seed an editor with the previous render's file before the parent is notified.
  const observer = useQuery({ ...options, enabled: false });
  const cached = observer.data;
  const file = cached?.kind === "text" && cached.path === initial.path ? cached : initial;
  const filter = { queryKey: options.queryKey, exact: true };
  const key = documentDraftKey(sessionId, file.path);
  const subscribe = useCallback((listener: () => void) => documentDrafts.subscribe(key, listener), [key]);
  const read = () => documentDrafts.get(key);
  const current = useSyncExternalStore(subscribe, read, read);
  const editable = file.editable && file.writable && !file.truncated && file.size <= canvasFileLimits(queryPath).editBytes;
  // A read-only or cut-off preview must never consume an editable draft. A pending write
  // still needs a draft even if the user typed back to the *old* disk content meanwhile.
  const matched = editable && !current?.saving && current?.content === file.content;
  const edit = editable && !matched ? current : undefined;
  const content = edit?.content ?? file.content;
  const saving = Boolean(current?.saving);
  const conflicted = !!edit && edit.baseRevision !== file.revision && edit.content !== file.content;

  useLayoutEffect(() => {
    if (matched && current === documentDrafts.get(key)) documentDrafts.set(key, kind, undefined);
  }, [matched, current, key, kind]);
  useEffect(() => () => documentDrafts.checkpoint(key), [key]);

  const change = (next: string): void => {
    if (!editable) return;
    const previous = read();
    if (next === (previous?.content ?? file.content)) return;
    documentDrafts.set(key, kind, !previous?.saving && next === file.content ? undefined : {
      baseRevision: previous?.baseRevision ?? file.revision,
      baseContent: previous?.baseContent ?? file.content,
      content: next,
      saving: previous?.saving,
    });
  };

  const save = useMutation({
    // Detach on file/connection changes. An in-flight mutation must keep its original
    // cache and draft keys, even if this component is reused for a different document.
    mutationKey: [...options.queryKey, file.path, kind],
    retry: false,
    gcTime: 0,
    mutationFn: ({ request, writer }: { request: DocumentEdit; writer: DocumentWriter }) => {
      if (!connection) throw new Error("Unable to connect");
      return writer(connection, sessionId, file, request);
    },
    onMutate: () => queryClient.cancelQueries(filter),
    onSuccess: (saved) => {
      // A poll can start *during* the write. Cancel synchronously before publishing the
      // acknowledged version, including when the originating editor has already unmounted.
      void queryClient.cancelQueries(filter);
      queryClient.setQueryData(options.queryKey, saved);
      const latest = read();
      documentDrafts.set(key, kind, latest && latest.content !== saved.content
        ? { baseRevision: saved.revision, baseContent: saved.content, content: latest.content }
        : undefined);
      documentDrafts.checkpoint(key);
      if (connection) void queryClient.invalidateQueries({ queryKey: sessionFilesKey(connection, sessionId) });
    },
    onError: (error) => {
      const latest = read();
      if (latest) documentDrafts.set(key, kind, { ...latest, saving: false, error: error.message });
      void queryClient.invalidateQueries(filter);
    },
  });
  const saveDraft = (): void => {
    if (!edit || saving || conflicted || edit !== read()) return;
    documentDrafts.set(key, kind, { ...edit, saving: true, error: undefined });
    save.mutate({ request: edit, writer: write });
  };
  const discard = (): void => {
    if (edit && !saving && edit === read()) documentDrafts.set(key, kind, undefined);
  };
  const keepMine = (): void => {
    if (!conflicted || saving || edit !== read()) return;
    documentDrafts.set(key, kind, { baseRevision: file.revision, baseContent: file.content, content });
  };

  // Keep background polls silent for Markdown and tables.
  const [manualRefresh, setRefreshing] = useState(false);
  const refreshing = manualRefresh || (kind === "text" && observer.isFetching);
  const refresh = (): void => {
    if (!connection || saving || refreshing) return;
    setRefreshing(true);
    void queryClient.refetchQueries(filter).finally(() => setRefreshing(false));
  };
  return {
    key, file, editable, edit, content, dirty: !!edit, saving, conflicted, error: edit?.error,
    connected: !!connection, refreshing, refresh, change, saveDraft, discard, keepMine,
  };
}
