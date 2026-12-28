# Connect Discord from chat

Goal: verify the intended bot can see the intended server channel without sending anything. Explain which step needs the person; do the Promi steps here. Reuse working setup. Don't assume the person wants monitoring, account-wide discovery or access to message history.

## 1. Turn on the optional plugin

Use `settings` to describe `plugin.discord`. If off, request `kind: "update"`, `key: "plugin.discord"`, `operation: "enable"`, `input: {}` and the current `revision`. The owner approves this in Promi. If pending, finish the turn and resume from the result in this chat. Don't repeat the request. Recheck that it's enabled and discover the Discord tools. If Settings specifically reports a reload is needed, follow that prompt.

Check `discord_link` with `action: "status"`. This is local: a `ready` credential is **not** proof of Discord access. If ready, go to step 4. For a locked Vault or an existing key needing approval, go to step 3. Otherwise ask: **“Do you already have a Discord bot you control, or should we create one?”** Don't ask to see the token.

## 2. Add a bot to the server

For a new bot, walk the owner through the [Discord Developer Portal](https://discord.com/developers/applications). They sign in themselves. Choose **New Application**, give it a recognizable name and create it. For an existing bot, select its application. Skip installation if it's already in the right server.

1. Under **Installation**, enable **Guild Install**. Under **Install Link**, use **Discord Provided Link**. In **Default Install Settings → Guild Install**, include the `bot` scope. User Install alone won't work. Leave **Requires OAuth2 Code Grant** off for a new bot. Don't change an existing integration's OAuth flow to make this work.
2. Choose **View Channels** and **Read Message History**. Save changes. Copy the install link, open it, choose **Add to Server**, select the server and authorize. The person installing needs **Manage Server**; if necessary, send the install link, never the token, to that server's admin. For a private bot the owner can instead use the portal's **OAuth2 → URL Generator** with `bot` and those permissions. Don't make it public just for setup.
3. Check the bot's role and channel overrides in Discord. Limit visibility to the intended channels. Add **Send Messages**, **Send Messages in Threads**, **Attach Files**, **Create Public Threads** or **Add Reactions** only for features requested. Permissions do not authorize Promi to post.
4. For ordinary message text, attachments and embeds beyond direct bot mentions, discuss **Bot → Privileged Gateway Intents → Message Content Intent**. Turn it on and save only if needed and permitted. Discord may require approval. A direct bot mention is a useful first test without this broader access. No Presence or Server Members intent is needed.

## 3. Connect the key privately

Describe `plugin.discord` **again**. Use `settings` with `kind: "authorize_plugin"`, `key: "plugin.discord"`, `field: "apiKey"` and the new `revision`. This opens Promi's [private Vault card](promi://features/vault.md). Stop on cancellation. Don't substitute a chat question, terminal command or regular configuration value.

- The owner creates or unlocks the Vault and selects an existing saved bot key, or adds a key named `discord.bot`. For a new key, use **Bot → Token** in the portal. If Discord only offers **Reset Token**, explain first: resetting invalidates the previous token everywhere. Don't reset a working bot. For a new bot, the owner generates the token and pastes it directly into the private **Value** field, without `Bot ` or quotes. Never use an application ID, client secret, public key or personal account token.
- Save the key, then approve use by **Discord** for **discord.com**. Saving alone is not approval. A pending change completes in a later chat result. Wait for it and recheck `discord_link` status. Don't keep submitting approvals.

## 4. Verify without posting

Ask: **“Copy the link to the server text channel or thread you want to use. May I verify it and set it as this chat's default? I won't read messages or post.”** Use `discord_link` with `action: "link"` and that `url` only after agreement. It checks the bot account and channel with Discord. Confirm the returned bot name and destination with the person. This default is local to this chat and clears on restart. `unlink` removes it, not a watch. If they prefer no default, offer `discord_channels` discovery with permission; a server list alone doesn't verify a specific channel.

If the person wants to test reading, have them send a harmless real @mention using Discord's picker and authorize reading that post. Use `discord_read` on the chosen channel with that message ID. No bot post is needed. For a requested watch, read `skill://discord-conversations`, check existing subscriptions, agree on scope, then confirm `listening` before testing a **new** mention. Don't auto-subscribe or post a test message.

Report what actually worked, e.g. **“Connected as Garden Bot to #garden. I verified the channel. No watch is running and nothing was posted.”** Only say no watches are running if checked; otherwise say none was started here.

## If something fails

- **Unauthorized:** check that the selected private key is the raw bot token from this application. Reapprove via the card. Never display the key.
- **Missing access / unknown channel:** check the server installation, channel overrides, thread access and link. Use a server text channel or accessible thread, not a DM or forum parent.
- **Empty history or missing bodies:** check Read Message History and Message Content Intent. An empty result alone isn't proof of access.
- **Vault locked:** unlock Vault and check access again. An unchanged approval survives restart. If approval is required (for example, after replacing the token or upgrading from an older approval), review the bot and destination and approve privately. A changed source may need a replacement watch. Check for duplicates and preserve history; ask before removing anything.

Discord references: [creating and installing a bot](https://docs.discord.com/developers/quick-start/getting-started), [OAuth2](https://docs.discord.com/developers/topics/oauth2), [message content](https://docs.discord.com/developers/events/gateway).
