import { designAssetsPath, submitSessionMessage } from "@promi/client";
import type { DesignCommentsResult, DesignDiscussion, DesignPick, DiscussionChange } from "@promi/protocol";
import { skipToken, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { usePicking } from "../picking/pick-session.js";
import { useCanvas } from "./actions.js";
import { useDesignDiscussions } from "./design-discussions.js";
import { ViewerHeaderAction } from "./ViewerHeader.js";
import { designBatch, readDesignPick } from "./design-pick.js";

export interface EditorProps {
  source: string;
  onChange?(source: string): void;
  revealPick?: DesignPick;
  discussions?: DesignDiscussion[];
  onDiscussionChange(change: DiscussionChange): Promise<void>;
}
interface Editor {
  update(props: EditorProps): void;
  dispose(): void;
}
type Mount = (container: HTMLElement, props: EditorProps) => Editor;

// Only the host's fixed, trusted UI is imported. The TSX remains data: its
// execution belongs exclusively to the runner's nested sandbox.
async function loadEditor(path: string) {
  // Vite adds ?import to relative dynamic imports in development. The fixed
  // asset route accepts only the exact module name, including in the demo.
  const moduleUrl = `${window.location.origin}${path}editor.mjs`;
  const { mountEditor }: { mountEditor: Mount } = await import(/* @vite-ignore */ moduleUrl);
  return { mountEditor, stylesheet: `${path}editor.css` };
}

export function DesignPreview({ path, revision, dirty, source, onChange }: Pick<EditorProps, "source" | "onChange"> & {
  path: string; revision: string; dirty: boolean;
}) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  // Temporary changes to read-only files are also draft versions.
  const [temporary, setTemporary] = useState<string>();
  const shown = onChange ? source : temporary ?? source;
  const comments = useDesignDiscussions(connection, { sessionId, path, revision, draft: dirty || shown !== source ? shown : undefined });
  const { edit } = usePicking(sessionId);
  const existing = edit?.existing;
  const revealPick = useMemo(() => existing?.source === path ? readDesignPick(existing) : undefined, [existing, path]);
  const editor = useQuery({
    queryKey: ["core", connection?.httpOrigin, connection?.serverId, "design-editor"],
    queryFn: connection ? async ({ signal }) => loadEditor(import.meta.env.DEV && window.promi
      ? "/app/design-assets/dev/" : await designAssetsPath(connection, signal)) : skipToken,
    retry: false,
  });
  if (!editor.data) return <p className="canvas-file-state" role="status">{editor.error
    ? "Couldn’t open the design editor. You can still open the source from More file actions." : "Opening design…"}</p>;
  return <>
    <link rel="stylesheet" href={editor.data.stylesheet} />
    {!onChange && <p className="canvas-file-notice">Read only. Changes in this preview won’t be saved.</p>}
    {comments.error && <p className="canvas-file-notice" role="status">{comments.error}</p>}
    {!comments.error && comments.result && <SendComments key={JSON.stringify([connection?.serverId, sessionId, path])} sessionId={sessionId} path={path} result={comments.result} />}
    <EditorMount mount={editor.data.mountEditor} source={shown} onChange={onChange ?? setTemporary} revealPick={revealPick}
      discussions={comments.result?.threads} onDiscussionChange={comments.change} />
  </>;
}

function SendComments({ sessionId, path, result }: { sessionId: string; path: string; result: DesignCommentsResult }) {
  const connection = useCoreConnection();
  const client = useQueryClient();
  const batch = useMemo(() => designBatch(path, result), [path, result]);
  const mutationKey = ["send-design-comments", connection?.serverId, connection?.httpOrigin, sessionId, path];
  // The same file can switch between a peek and full screen while sending.
  // Follow that submission, but never carry its status into a different chat.
  const last = useMutationState({
    filters: { mutationKey, exact: true },
    select: m => ({ status: m.state.status, version: m.state.data }),
  }).at(-1);
  const pending = last?.status === "pending";
  const current = last?.version === batch.version;
  const sent = current && last?.status === "success";
  const warning = batch.error ?? (last?.status === "error"
    ? "Couldn’t confirm delivery. Check this chat before sending again." : undefined);
  const { mutate } = useMutation({
    mutationKey, retry: false, networkMode: "always",
    // Never queue an offline retry or send the composer's unrelated draft.
    mutationFn: async ({ target, message, version }: { target: string; message: string; version: string }) => {
      if (!connection) throw new Error("Design comments unavailable");
      await submitSessionMessage(connection, target, message, []);
      return version;
    },
  });
  function send() {
    if (!connection || !batch.message || sent || client.isMutating({ mutationKey, exact: true })) return;
    mutate({ target: sessionId, message: batch.message, version: batch.version });
  }
  return <>
    <ViewerHeaderAction>
      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:min-h-11 max-sm:min-h-11" data-keep-peek-open data-semantic-id="send-design-comments"
        disabled={!connection || !batch.message || pending || sent} onClick={send}
        title={sent ? "Sent to this chat" : "Send all open design comments directly to this chat"}>
        <span role="status">{pending ? "Sending…" : sent ? `Sent (${batch.count})` : <>Send<span className="max-[480px]:sr-only"> comments</span> ({batch.count})</>}</span>
      </Button>
    </ViewerHeaderAction>
    {warning && <p className="canvas-file-save-error" role="alert">{warning}</p>}
  </>;
}

function EditorMount({ mount, ...props }: EditorProps & { mount: Mount }) {
  const node = useRef<HTMLDivElement>(null);
  const instance = useRef<Editor | undefined>(undefined);
  // One external React root per visible editor. Echo every committed draft and
  // current callback without remounting the boards on option changes or Save.
  useLayoutEffect(() => {
    if (instance.current) instance.current.update(props);
    else if (node.current) instance.current = mount(node.current, props);
  });
  useLayoutEffect(() => () => {
    instance.current?.dispose();
    instance.current = undefined;
  }, [mount]);
  return <div className="min-h-0 min-w-0 flex-1 overflow-hidden" data-semantic-id="design-editor" ref={node} />;
}
