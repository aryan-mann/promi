import { designComments } from "@promi/client";
import type { CoreConnection, DiscussionChange } from "@promi/protocol";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

interface Binding {
  sessionId: string;
  path: string;
  revision: string;
  draft?: string;
}

async function digest(source: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Don't put the draft text in a cache key or read the file for every slider tick.
// Until the digest matches exactly, neither old pins nor their Send action apply.
function useDraftRevision(draft: string | undefined) {
  const [ready, setReady] = useState<{ source: string; hash?: string }>();
  useEffect(() => {
    if (draft === undefined) return;
    let active = true;
    const timer = setTimeout(() => {
      void digest(draft).then(hash => {
        if (active) setReady({ source: draft, hash });
      }, () => { if (active) setReady({ source: draft }); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [draft]);
  if (draft === undefined) return { previewRevision: undefined };
  if (ready?.source !== draft) return { pending: true };
  return { previewRevision: ready.hash, failed: !ready.hash };
}

export function useDesignDiscussions(connection: CoreConnection | undefined, { sessionId, path, revision, draft }: Binding) {
  const client = useQueryClient();
  const { previewRevision, pending, failed } = useDraftRevision(draft);
  const scope = useMemo(() => ({
    key: ["core", connection?.serverId, connection?.httpOrigin, "session", sessionId, "design-comments", path, revision],
  }), [connection, sessionId, path, revision, draft]);
  const active = useRef<typeof scope | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    return () => { active.current = null; };
  }, [scope]);
  const query = useQuery({
    queryKey: [...scope.key, pending || failed ? "pending" : previewRevision],
    queryFn: connection && !pending && !failed ? ({ signal }) => designComments(connection, sessionId,
      { path, revision, ...(previewRevision && { previewRevision }) }, signal) : skipToken,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 2500,
    retry: false,
  });
  const { mutateAsync } = useMutation({
    retry: false,
    gcTime: 0,
    // Capture the target with the event, not the next render's mutation options.
    mutationFn: async (event: { target: typeof scope; change: DiscussionChange; hash?: string }) => {
      if (!connection || active.current !== event.target) throw new Error("The design changed. Try again.");
      return designComments(connection, sessionId, { path, revision, ...(event.hash && { previewRevision: event.hash }), change: event.change });
    },
    onSuccess(result, event) {
      const queryKey = [...event.target.key, event.hash];
      // A poll must not replace an acknowledged write. A newer draft needs its
      // own outdated calculation rather than the previous revision's response.
      void client.cancelQueries({ queryKey, exact: true });
      if (active.current === event.target) client.setQueryData(queryKey, result);
      else void client.invalidateQueries({ queryKey: event.target.key.slice(0, -1) });
    },
  });
  return {
    error: failed ? "Can’t identify this draft. Open Promi over HTTPS or save the file to comment."
      : query.isError ? "Couldn’t refresh design comments. Retrying…" : undefined,
    result: query.data,
    async change(change: DiscussionChange) {
      // A deliberate save can beat the debounce. Hash this exact visible draft now.
      const hash = draft === undefined ? undefined : previewRevision ?? await digest(draft);
      await mutateAsync({ target: scope, change, hash });
    },
  };
}
