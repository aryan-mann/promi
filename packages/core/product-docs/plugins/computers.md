# Computer connection plugins

Computer connections let a trusted plugin supply a desktop view, screenshots, or mouse and keyboard
control for a computer. Promi supplies the canvas, permission prompts and Stop controls. No real
computer driver is bundled: adding these hooks does not enable screen sharing or device control.

A plugin may offer live viewing, assistant screenshots/actions, or both. Viewing a desktop does not
send it to the model or give anyone control. The user approves a short connection separately from
enabling the plugin; assistant actions require their own approval. Screenshots deliberately returned
to the assistant may be sent to its selected model and retained in chat history.

A connection appears in the canvas picker only when its plugin offers it. Choose a screen and
connect to view it; opt into keyboard/mouse control separately. Stop sharing or Stop access ends
the associated grant. Hidden/closed viewers and lost heartbeats end their human connection;
assistant access has its own approval and lifetime. Expiry, plugin changes and Reload end the
corresponding access; reconnecting does not silently restore it. A native or remote backend must also show
its own source-side indicator and stop access when its OS permission ends.

Computer plugins are trusted executable code, not sandboxed device drivers. Review their source,
helper installation, permissions, connection destinations and licenses before enabling one.
Do not place passwords or pairing secrets in chat or ordinary plugin settings. Raw backend
addresses and connection credentials must not enter canvas layouts or model tool results. Installing a native helper, changing OS permissions or exposing a service always needs
its own explicit approval.

Plugin authors: [computer provider development](promi://dev/computer-providers.md) documents the
versioned host contract. Ordinary [plugin pages](promi://plugins/pages.md) remain isolated and cannot
open arbitrary network/device connections; these hooks do not relax their sandbox.
