# Reload, Restart and Rebuild

Open **Settings → App → App & updates** for reload, restart and update controls. Use **Reload resources** for skills, plugins, prompts, configuration and credentials. Chat resources rebind when it is safe; shared configuration remains shared. Reload does not compile application changes.

Supported production browser launches also offer:

- **Restart:** reset the full application using its existing build.
- **Apply local changes:** update the full application using changes saved on this computer, including its browser interface and required dependencies. Required packages may be downloaded while the current app remains available. This is the assistant’s Rebuild action.
- **Restore:** return to the previous compatible app version. This is the assistant’s Rollback action. This never restores your data or reverses a database migration; some changes cannot be rolled back.

There are only two build slots. Once a rebuild succeeds, the previous build is available in standby. The next rebuild replaces that older copy, even if the new build fails. Your current build is not overwritten during compilation.

New repository builds install their required packages separately, so applying dependency changes does not change the running app. The local lockfile must already describe those changes. Installing packages directly into the checkout still requires stopping the launcher first; Apply handles installation separately.

During an update, new work pauses while active work wraps up. When the confirmation says **60 seconds**, Promi warns active assistants and then interrupts what is still running at the deadline. You can cancel the update before it begins stopping, or choose **Stop work now**. Interrupted chats are marked unread for you to review; Promi does not automatically redo interrupted replies. Older builds can still wait indefinitely and say so in the confirmation.

Every assistant-requested lifecycle change needs human confirmation. The assistant returns the queued job without waiting for its own conversation to end. Acceptance is not completion. A rebuild requested in chat posts its result back to that chat and wakes the assistant when it can respond, even after Promi restarts. If the original result is unavailable, Promi says so instead of assuming success. Rebuilds started from Settings do not wake a chat.

After a rebuild, an old page may need to load the updated application before submitting more work. A centered update prompt offers **Save and Load**. Composer drafts and prepared attachments are saved first; unsaved file edits and other forms are not. Choose **Keep Page Open** to copy them before continuing; a compact reminder lets you reopen the prompt. A draft-saving error prevents refresh. Updates never reload the page automatically. Do not resend a message merely because the connection dropped: first check whether it was already accepted.

If Promi cannot connect or start, open `/__supervisor` at the same browser address. The independent recovery page shows status, available Restart/Apply/Restore actions and diagnostics even when the app is unavailable. Settings and the app-wide connection error screen link to recovery in a separate tab, keeping drafts in the original page. The chat composer’s reconnecting state does not offer this link. Sign in there with your Promi password. A failed first build can be retried after fixing the local source; uncertain profile changes or unverifiable ownership still require operator recovery.

For a source-checkout production launch, you can also finish active work, save drafts, stop the existing launcher, then run `pnpm start:tailscale:fresh` (or `pnpm start:fresh` locally). This loads the latest supervisor and builds local app source before starting, preserving chats and settings. It installs the required locked packages for the new build and preserves live-process locks and recovery checks. Ordinary `pnpm start:tailscale` reuses the existing compiled app.

## Promi for Mac

In the installed app, choose **Promi → Check for Updates**. **Check Automatically** checks GitHub on startup and daily. You choose whether to download. Finish active work and save edits before restarting. Choosing **Later** after downloading applies the update on the next launch. Use **Show in Menu Bar** and **Open at Login** if wanted. Closing the window leaves Promi running. Quitting stops it.

An update replaces the application. Your plugins, their saved copies, settings and chats live separately. A plugin may still need changes for compatibility. Keep personal changes to Promi itself in a separate source checkout. **Help → Copy Prompt to Port Custom Changes** gives you a request to paste into chat with your checkout or patch. Copying does not start a chat, inspect your files or change code.

## Other launchers

Development, Electron, compiled distributions and older launches may not support these controls. Read the reported capability and reason; do not replace a disabled action with an unapproved process kill or launch. Initial supervisor adoption, supervisor updates and Node/pnpm changes still need a manual launch. Application dependency changes can use Apply.
