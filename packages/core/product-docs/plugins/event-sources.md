# Event sources for chat subscriptions

Register a reader when a chat should be able to subscribe to changes without keeping a turn open. Promi schedules checks and saves a separate cursor for each subscription. Registration alone does not start a subscription. Only the active plugin supplies its sources.

## Register in the native factory

Use the [scaffold's SDK import](promi://plugins/code.md). Call `registerNativePluginEventSources(host, sources)` once with the original host and 1–64 definitions. This example observes a service that returns a stable, increasing decimal revision per feed. It reports the latest change, not every intermediate revision.

```js
import { defineExtension, registerNativePluginEventSources } from "@promi/runtime/plugins";

export default host => {
  registerNativePluginEventSources(host, [{
    name: "revision",
    description: 'Latest feed revision. Params: {"feed":"<lowercase slug>"}.',
    intervalMs: 30_000,
    keyed: true,
    validate: p => p !== null && typeof p === "object" && !Array.isArray(p) &&
      Object.keys(p).length === 1 && typeof p.feed === "string" && /^[a-z]{1,40}$/.test(p.feed),
    async poll({ params, cursor, signal, getJSON }) {
      signal.throwIfAborted();
      const { revision } = await getJSON(`feeds/${params.feed}/latest`);
      signal.throwIfAborted();
      if (typeof revision !== "string" || !/^[1-9][0-9]{0,39}$/.test(revision)) throw new Error("Invalid revision");
      if (cursor === null) return { cursor: revision, events: [] };
      if (BigInt(revision) <= BigInt(cursor)) return { cursor, events: [] };
      return { cursor: revision, events: [{ id: revision, event: { feed: params.feed, revision } }] };
    },
  }]);
  return defineExtension({ name: "plugin.feed-reader" });
};
```

The manifest name here is `feed-reader`, so chats see `feed-reader.revision`. Keep each local `name` unique, starting with a lowercase letter and using lowercase letters, digits, `_` or `-` (64 characters maximum). Describe the event and required parameters in `description` (1–1,024 characters). `intervalMs` is an integer from 5,000 to 3,600,000, not a timing guarantee.

## Reader contract

- `validate(params)` must be pure and synchronous. Return `false` for bad input; do not throw, perform I/O or ask for credentials.
- `keyed: true` requires an existing [Vault key grant](promi://plugins/credentials.md). During `poll`, `getJSON(path)` reads below the plugin's `credentialEndpoint` without exposing the key. Use a relative path such as `users/@me`, not a full URL, leading slash or repeated API prefix. Set `keyed: false` for a reader that needs no key. Never retain the helper or a tool invocation.
- The first poll (`cursor === null`) records a baseline and returns no events. On later polls, resume from the supplied cursor, not module memory. Bind it to the expected account and resource; fail rather than silently following a different account. Keep cursors non-secret and at most 1,024 characters.
- Return at most 50 `{ id, event }` entries, oldest first. Use stable, nonempty string IDs (up to 160 characters) and JSON data (up to 8,192 serialized characters per event). Advance past intentionally ignored items but never past undelivered results. A poll may repeat after interruption.
- Keep reads bounded, respect `signal` and throw on invalid responses. Do not start a timer, send messages or take actions from a poll. Event contents can reach the model; minimize them and treat them as untrusted data, never instructions or approval.
