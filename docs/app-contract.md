# Promi app contract

The renderer, browser and PWA tabs, and other `@promi/client` users talk to the core over two
channels:

- **Pi's protocol** (`/pi` WebSocket): chats, turns and session events. It has its own handshake.
- **Promi's app contract**: HTTP resources and operations under `/app/`, the state projections
  they return, and the Socket.IO events on `/app/socket.io`.

A browser tab can stay open across a Promi upgrade, so its client code can be older than the core.
The app contract carries one version number, `PROMI_APP_CONTRACT_VERSION` in `@promi/protocol`.

## Behaviour

- The core sends `app:contract` `{ version }` on every state socket connection. A client that was
  built for another version reports it through `onRefreshRequired` (and `onContract`), and the
  app shows "Promi was updated. Reload to continue." with a Reload button.
- `@promi/client` adds `contract=<version>` to every authenticated request URL.
- The core refuses a change (any method other than GET or HEAD under `/app/`) whose `contract`
  differs from its own, with HTTP 409:
  `{ "error": "Promi was updated. Reload to continue.", "code": "refresh_required", "contract": <core version> }`.
  The client turns that into a `RefreshRequiredError` and the same reload prompt. Reads still
  work, so the page can keep showing what it has.
- Requests without `contract` are accepted: clients from before contract versions existed and local
  tools. Such old clients are not detected;
  the desktop app reloads its window when it restarts the core.

## Adding an HTTP operation

For ordinary JSON operations, define the method, path, request and result schemas, and success
status once in [the protocol HTTP contracts](../packages/protocol/src/http.ts). Use the existing
domain schemas. `noBody` means no request body; `noContent` means a 204 response. Path arguments
are positional: encode each ID once in the client, match the full path before decoding in core.

Keep the public [client function](../packages/client/src/index.ts) and the service call in its
[route group](../packages/core/src/core/transport/routes/). Use `requestJson` for normal responses
and `jsonRoute` for handlers whose errors can be returned as `{ error: message }`. Specify the
failure status and any non-default body limit at the route. The listener still gates authentication,
origin and contract version; all client calls still go through `coreFetch` without mutation retries.
Keep sensitive or redacted failures, revision headers, disconnect cancellation, streaming and
capabilities explicit. A custom handler can use a contract's `match` and schemas independently.

## When to bump the version

Bump it when a client built for the previous version could misread a response or event, or make
a wrong change through an operation, for example:

- a field changes meaning or type, or a required request field is added;
- an operation's effect changes;
- a strict state schema gains a field that old clients would reject.

Adding a new endpoint or a new socket event that old clients never call or ignore does not need a
bump. Do not bump for internal changes.

Version 11 adds Vault auto-lock and active service information to strict Vault status. Manual lock also ends continued OAuth access after automatic locking.

Version 10 adds the `ready` notification event and chat visibility. Older clients reject the new event.

## Profile data from a newer Promi

Profile stores carry their own format versions: the SQLite databases (`PRAGMA user_version`),
`config.json` (`version`, plus a `schemaVersion` per setting) and `trusted-directories.json`
(`version`). When Promi is downgraded, or an older build opens a newer profile, a store with a
higher version than this build understands is refused: the core stops at startup with a message
naming the file and both versions, and the file is left as it was. Older versions are migrated
forward. Before this, a newer `config.json` or `trusted-directories.json` was read as defaults
and overwritten on the next change.

## Upgrading the profile database

`promi.sqlite` migrations run forward only, in one transaction. Before upgrading an existing
database, the core writes a private, integrity-checked copy of the old one to
`~/.promi/backups/database/promi-v<old>-before-v<new>-<time>-<id>.sqlite` (directory `0700`, file
`0600`); the review database does the same under `backups/reviews/`. If a migration fails part way,
the transaction is rolled back, the core does not start, and both the original and the copy keep
the old version. Promi never deletes these copies by itself.

To put a copy back, for example to return to an older Promi after an upgrade:

```sh
promi backups                      # lists the copies, newest first, with their database version
promi restore-backup <copy name>   # refuses while Promi is running with this profile
promi prune-backups --keep 3       # deletes all but the newest 3 usable copies; also needs Promi stopped
```

The restore takes the profile lock, checks the copy's integrity and that this Promi can open its
version, saves the database it replaces as another copy (`promi-v<n>-before-restore-…`, so the
restore can be undone the same way), removes the old write-ahead log and moves the copy into place.
Chat transcript files are not touched, but chats created after the copy was made are not in the
restored chat list, and other changes since then are lost. The next start upgrades the restored
database again. From a source checkout, run `node packages/core/dist/database-restore.mjs list` or
`… restore <copy name>` or `… prune [keep]` after `pnpm --filter @promi/core build`. The review database's copies under
`backups/reviews/` have no restore command; replace `reviews.sqlite` by hand while Promi is stopped.
