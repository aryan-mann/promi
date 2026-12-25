import { updateMcpSignIn } from "@promi/client";
import type { McpSignInRequest, McpSignInResult } from "@promi/protocol";
import { useState } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";

export function ServiceSignIn({ server, name, status, cardId }: { server: string; name: string; status: "available" | "pending" | "failed"; cardId?: string }) {
  const connection = useCoreConnection();
  // Authorization links and pasted redirects belong only to the open host-owned form (not chat metadata).
  const [link, setLink] = useState<Extract<McpSignInResult, { status: "pending" }>>();
  const [pendingAction, setPendingAction] = useState<McpSignInRequest["action"] | null>(null);
  const [error, setError] = useState("");
  const busy = pendingAction !== null;
  async function send(request: McpSignInRequest) {
    if (!connection || busy) return;
    setPendingAction(request.action);
    setError("");
    if (request.action === "start") setLink(undefined);
    try {
      const result = await updateMcpSignIn(connection, server, request, cardId);
      setLink(result.status === "pending" ? result : undefined);
    } catch (cause) {
      // Preserve the active sign-in form when a pasted redirect URL fails validation so the user can retry.
      if (request.action !== "submit") setLink(undefined);
      setError(cause instanceof Error ? cause.message : "Could not update sign-in.");
    } finally { setPendingAction(null); }
  }
  return <div className="model-oauth-flow">
    {link && status === "pending" ? <>
      <div className="model-oauth-row">
        <Button size="sm" render={<a href={link.authorizationUrl} target="_blank" rel="noreferrer" />}>Open sign-in page</Button>
        {!cardId ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ action: "cancel", id: link.id })}>
          {pendingAction === "cancel" ? "Cancelling…" : "Cancel"}
        </Button> : null}
      </div>
      <p>On another device, copy the full address after sign-in and paste it here.</p>
      <form className="model-oauth-code-form" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const redirectUrl = new FormData(form).get("redirect");
        if (typeof redirectUrl === "string" && redirectUrl.trim()) {
          form.reset();
          void send({ action: "submit", id: link.id, redirectUrl: redirectUrl.trim() });
        }
      }}>
        <Input aria-label={`${name} redirect URL`} name="redirect" type="password" autoComplete="off" spellCheck={false}
          placeholder="Full redirect URL" required maxLength={16384} />
        <Button type="submit" size="sm" disabled={busy}>{pendingAction === "submit" ? "Signing in…" : "Continue"}</Button>
      </form>
    </> : <Button size="sm" disabled={busy || !connection} onClick={() => void send({ action: "start" })}>
      {pendingAction === "start" ? "Opening…" : status === "pending" ? "Resume sign-in" : "Sign in"}
    </Button>}
    {error || status === "failed" ? <p role="alert" className="model-oauth-error">{error || "Sign-in failed. Try again."}</p> : null}
  </div>;
}
