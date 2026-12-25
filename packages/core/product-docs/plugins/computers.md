# Computer connection plugins

Computer connections let a trusted plugin supply a desktop view, screenshots, or mouse and keyboard
control for a computer. Promi supplies the canvas, permission prompts and Stop controls. No real
computer driver is bundled: adding these hooks does not enable screen sharing or device control.

## Using the optional Computer use plugin

Enable **Computer use** in **Settings → Plugins**. Ask “Set up computer use” or name an open
app to inspect. Promi offers to install a verified Cua Driver if needed. Installation does not
approve observation or control. For websites, Promi uses a temporary browser, not your signed-in
profile. This requires a supported installed Chromium-family browser.

On Mac, Promi offers to put Cua Driver in your home **Applications** folder, reusing a verified
cached copy when available. Approve the permission check in chat. Promi guides you through one
missing switch at a time in **System Settings → Privacy & Security**. Turn on **Cua Driver**
only, never Node or Terminal. Return to chat after each switch. If setup pauses, ask “Resume
computer setup.” Checking permissions does not take a screenshot. macOS may ask separately
when you first request one.

Window discovery, connecting to a target and each assistant input are separate decisions.
Use **Stop access** on the computer canvas to end access; stopping does not undo a click already sent.
This plugin offers assistant observations, not live video. The assistant connection lasts no longer
than the current turn or five minutes. Visible content and screenshots may reach the selected model
and remain in history. Keep secrets, login flows and sensitive windows out of view. Do not retry
uncertain actions without checking their effects. Disabling the plugin does not remove OS permissions.

## Other connections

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
