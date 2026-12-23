# Slash commands

A slash command is a shortcut a person submits, such as `/standup short` or `/memory:status`.
The composer lists its description and can suggest arguments. Commands are not model tools.
For model-callable behavior, provide a [tool](promi://plugins/tools.md) instead.

Native plugins register actual native callbacks through `@promi/runtime/plugins`; legacy
`pi.registerCommand` callbacks and Coding Agent contexts are not portable to this contract.

```ts
import { defineExtension, registerNativePluginCommands,
  type NativePluginFactory } from "@promi/runtime/plugins";

const plugin: NativePluginFactory = host => {
  registerNativePluginCommands(host, [{
    name: "standup",
    description: "Draft a standup in the selected style",
    argumentHint: "short|detailed",
    execution: "idle",
    complete: prefix => ["short", "detailed"].filter(value => value.startsWith(prefix))
      .map(value => ({ value, label: value })),
    async execute(args, context) {
      const style = args.trim() || await context.select("Style", ["short", "detailed"]);
      if (!style) return; // person cancelled
      await context.submit(`Draft a ${style} standup from the notes I have provided.`);
    },
  }]);
  return defineExtension({ name: `plugin.${host.source.plugin}` });
};
export default plugin;
```

Register once in the approved factory. Names are stable lower-case identifiers without `/`;
keep them unique. Host command names and `skill:` names are reserved. Duplicate names are refused,
not redirected to another handler. Disabling/reloading the source retires its old callbacks.
There is no legacy callback capture or implicit command migration.

## Callback context

`execute(argumentsText, context)` receives the text after the command and a source-bound context:

- `chatId` identifies the actual current chat, not an argument-selected target.
- `conversation` exposes the real native conversation's committed read APIs (`entries`, `context`,
  `id`); use `context.nativeContext` for their native context parameter.
- `notify(message, level?)` reports portable status through the app.
- `select(title, choices)` shows a host-owned choice and returns a value or `undefined` on cancellation.
- `submit(text)` uses ordinary product message admission. It does not bypass queueing, model selection,
  trust, permissions or reload admission.
- `signal` and `assertCurrent()` let the command check cancellation and the original caller/source.

No AgentSession, raw Models, credentials, arbitrary tool-result injection or unchecked tool-call API
is supplied. Command code is already approved trusted Node code, not a sandbox. Do not request secrets
in dialogs or notifications. Recheck current authority around awaited work; do not retain the context
for later background actions.

`complete(prefix, context)` receives only the read context, not notification/selection/submission
methods. Return up to 50 bounded `{ value, label, description? }` suggestions. Completions must be
read-only and must not start inference or mutate data. Selection inserts text only; the command runs
only when the person submits it. Invalid results fail validation rather than being silently rewritten.

## When commands run

Commands default to `execution: "idle"`, waiting for the actual native conversation to finish its
current run. Use `"immediate"` only for a read-only status/view or other action safe alongside model
work. It does not interrupt the current response or bypass permissions. Commands for one chat are
serialized; changing the source invalidates a queued command rather than replaying it with new code.
Native contract 1 accepts these two explicit timings, not a legacy argument-resolver callback.

Keep commands that submit a new model request at idle. A command cannot synchronously reload its own
source and await its own drain: use the host's explicit Settings/safe-boundary reload mechanism.
Commands are not crash-replayed. After a failure or uncertain effect, inspect the outcome before
retrying. They cannot directly replace the composer draft.

## Prompt templates and skills

A prompt template is data, not a command callback: `/template arguments` expands the selected
profile/shared/bundled template once, then uses normal message admission. An interrupt-enabled
template steers an active native run; it is not another dispatcher or queue. `/skill:name` expands
an enabled selected skill as instructions/data. Host/native commands win name collisions and
expanded text is never dispatched again as a command.

Shared and package skills are externally managed. Settings cannot rewrite their frontmatter,
even to save the same enabled value. Profile-owned non-core skills remain toggleable. Disabling
an external skill must be done by its owner or by disabling the package through its normal lifecycle.
Skill/resource data never grants arbitrary filesystem or process access.
