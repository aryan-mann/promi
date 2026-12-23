# Action Cards

Offer a specific, human-started action without holding the originating tool open. The card stays in the requesting chat while the action is available or running. Code runs in the approved plugin, not in a card or an assistant message.

In the plugin factory, call `registerPluginActionCards(host, actions)` from `@promi/runtime/plugins`. Each action has a `name`, short `title`, `buttonLabel`, optional `description`, `describe(input)`, and `run(context)`. The plugin tool offers one registered action through `host.call(api, "promi.actions.offer", { name, input }, ctx)`. The tool gets an offer ID, not a success result. Use bounded, non-secret JSON input. Validate it and describe the exact target and effect in `describe`; don't use vague approval copy that conceals the action.

Only a click starts the `run` handler. It receives the same input, the chat ID, an abort signal and `assertCurrent()`. Respect abort, and check immediately before a consequential commit. Return `completed` only after verifying the outcome, or `cancelled` if the action was withdrawn. Report uncertainty honestly and never retry automatically. The handler does not inherit the original tool's authority or get permission to call private host operations. Action offers expire, are owned by the exact plugin source, and are not replayed after restart. A status note can inform the next turn; the card doesn't start a model turn.

Use text and the supplied button, not custom script or form fields. Secrets, credential inputs, and authorization redirects belong to their existing host-owned surfaces. Host sign-in and permission cards use their own controls and authority. Don't try to recreate either with a plugin action.
