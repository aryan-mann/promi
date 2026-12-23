# Compaction model

When a conversation grows too long, Promi compacts it: older messages are replaced by a written
summary so the chat can continue. `core.compaction` chooses which model, and at what effort, writes
that summary.

- **Model** (`model`): an enabled `provider/id`, exactly as Settings → Models lists it. Empty
  (`""`, the default, shown as **Same as chat**) uses each chat's own model, which is Promi's
  original behavior.
- **Effort** (`thinking`): `inherit` (the default, shown as **Same as chat**) uses the chat's
  thinking effort; otherwise `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, lowered
  automatically to what the model supports. An effort also applies when the model is **Same as
  chat**, so `{ "model": "", "thinking": "low" }` summarizes with each chat's model at low effort.

Change it in Settings → Models → **Conversation summaries**, which uses the same model and effort popup
as the composer, or with `settings` (`kind: "update"`) using the
`set` mutation and `{ "model": "provider/id", "thinking": "low" }` (either field may be omitted).
A model that is unknown or disabled is rejected before confirmation. The change applies to the
next compaction in every chat; no reload is needed.

## What it affects

- Manual `/compact`, compaction when a chat nears its context limit, and recovery after a context
  overflow all use the chosen model.
- The summary prompt and format are the same whichever model writes it.
- Branch summaries are not affected. Promi doesn't write them when you rewind or replay a turn; a
  plugin that asks for one still gets it from the chat's model.

## Fallback

If the chosen model is missing, disabled, not signed in, fails, returns nothing, or takes longer
than two minutes, the chat's own model writes the summary instead and Promi shows a short
warning. Stopping a compaction cancels it without falling back.
