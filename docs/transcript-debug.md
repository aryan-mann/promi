# Saved transcript debugger

On the local development server, open `/debug?chat=<chat-id>` on the same origin as the chat:

```text
http://127.0.0.1:55556/debug?chat=0c968fcb-9869-427a-b94b-565c6e52e8ba
```

Restart `pnpm dev` after adding this feature: the browser launcher itself does not hot-reload. Use the port printed by that launcher if it differs. The route reads only that instance's profile. A production chat ID is not available in `~/.promi-dev` unless you explicitly import it.

The viewer shows every saved entry in physical file order, including reasoning, text, tool calls and results, custom entries, compactions, and alternate branches. It preserves content-block order inside each assistant message instead of moving tool activity above the response. Entry and parent IDs identify the branches; call/result links jump between matching entries. This is an unfiltered diagnostic view, not the current-branch chat display.

Search filters entries in the selected readable or Raw JSON view without reordering them. Use the browser's Find command to highlight occurrences. Refresh takes another snapshot; unfinished streaming text may not have reached durable storage yet. Saved entry timestamps do not record individual token arrival times, and this is not a capture of the exact provider request/system prompt.

## Access and limits

This is a built-in host diagnostic, not a plugin or a model-callable tool. It is enabled by default only for local browser development. To enable it on a local production browser launcher, explicitly run:

```bash
PROMI_TRANSCRIPT_DEBUG=1 pnpm start
```

That makes the route available on the launcher's production port (normally 1337). Do not start two servers on that port. Tailscale launchers disable the route even when the variable is set. Electron does not enable it automatically.

The loopback-only `/debug` handler validates the Host, Origin, request method, and chat ID before supplying the core bearer in a server-side request. The authenticated core endpoint is `GET /app/sessions/:id/debug`; it is absent unless `PROMI_TRANSCRIPT_DEBUG=1` reaches the core. The launcher does not inject its bearer into the document; the transcript itself is not redacted. Responses are `no-store`, cannot be embedded, and permit only the viewer's hash-authorized script and styles. Transcript-supplied HTML is escaped, never executed; images are not loaded.

SQLite supplies the authoritative chat-to-session-file mapping. The reader opens only that mapped JSONL file in read-only mode, without `SessionManager`, plugin hydration, or chat activation. It does not repair incomplete entries: those appear with a warning. Files above 32 MiB are rejected explicitly rather than silently truncated. Original JSONL files remain the transcript store; the newer Session/Harness and SQLite transcript migration is deferred.

The page can contain private reasoning, credentials, and tool output. Treat screenshots, copied text, and saved copies accordingly.
