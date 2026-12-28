# Discord

Follow a conversation from a private Promi chat. The plugin registers event sources with Promi's subscription system. It doesn't automatically post, join a thread, or mirror your chat.

> “Watch #build for human mentions of our bot while you work. At each milestone, check for questions and post a short public progress update there. Reply directly to relevant questions. Bring decisions and anything private back to me here.”

## Set up

Ask **“Set up Discord”**. The optional plugin ships its own [guide](docs/index.md) and [step-by-step walkthrough](docs/setup.md), available to Promi even when off at `promi://plugin/discord/index.md`. Each owner supplies a bot token privately; nothing is bundled or shared.

1. Install a Discord bot in the intended server. Restrict it to the channels you need. Allow View Channel and Read Message History. Add Send Messages, Send Messages in Threads, Create Public Threads, Add Reactions or Attach Files only as needed. Administrator isn't required. Missing history permission can look like an empty channel.
2. Enable the plugin and ask Promi to connect Discord here. In the private card, choose an existing key or save the raw bot token without `Bot `, then approve Discord and `discord.com`. Never paste a token in chat or use a personal account. After restarting, unlock Vault. Reapprove Discord privately if prompted, including after replacing the bot token. A changed source may need a new subscription.
3. Supply a server channel or thread ID. Promi can list visible channels and active threads. A channel link is also accepted by the interactive tools. Each chat can have a temporary default destination; explicit destinations don't replace it. Restart or unlink clears the default, not subscriptions.

## Choose the audience and the watch

| Source | What arrives |
| --- | --- |
| `discord.message` | New mentions of this bot in one channel or thread. Set `mention` to a user ID to watch mentions of that user, or `any` for user, role and everyone mentions. |
| `discord.channel` | Ordinary posts and replies in one server text or announcement channel, not its child threads. |
| `discord.thread` | Ordinary posts and replies in one accessible thread, without needing a mention. |
| `discord.edits` | The current version of a post when its edit time changes between checks in the most recent 20 messages. Not deletions, every intermediate version, or an audit log. |

Pass `channel` as a numeric string in source parameters, optionally `author` to limit the sender. Bot-authored posts from other bots are included unless filtered; self, webhook and system posts are skipped. Use `return !event.bot;` for humans. Use Discord's actual mention picker, not a typed name. Only monitor spaces with appropriate permission. **Discord may hide text, attachments and embeds outside bot mentions without the Message Content privileged intent**, including for REST reads. No access bypass is attempted.

The first successful check sets a baseline. Mentions poll about every five seconds, other feeds about every fifteen. Missed or deleted posts and bursts can cause gaps. A silent test records history without waking the chat. Live batches wait for idle. Ask for history or a catch-up during work. Pause stops the watch; cancel also removes its history. Subscriptions, defaults and thread membership are independent.

## Work in the conversation

Read a timeline, fetch a message or its surroundings, and continue after a saved ID. Messages show send and edit times, links, reply IDs and limited attachment metadata, not file contents. Times are UTC. Edits don't move a post forward in the sent timeline.

**Posts, edits, thread creation and joining, typing and reactions are immediate.** Promi's security policies and Vault controls still apply. Use native replies within the same destination. Pings are suppressed unless one explicit user or bot is requested. Update a previous bot post by ID to avoid progress spam. A public thread can start from an existing post. The plugin does not reopen archived or locked threads, use DMs, moderate other users, or download attachments. HTML is still a downloadable `demo.html`. If delivery is uncertain, check Discord before trying again.

## Share a file or GIF

`discord_send` accepts text, files or both. Use `replyTo` for an existing message, including in a thread. Use the actual GIF/PNG rather than an HTML wrapper. The bot needs **Attach Files**. Discord controls previews and autoplay.

```json
{"channel":"123456789012345678","replyTo":"234567890123456789","files":[{"path":"demo/orbit.gif","name":"orbit.gif","description":"A cat floats through space"}]}
```

Use `discord_check_files` with the same `files` array for a local check, not an upload or reservation. Only regular non-hidden files under Promi's artifacts root are accepted, by relative or absolute path. No external URLs, links or arbitrary disk paths. Check contents and embedded metadata before sending; bytes are sent unchanged. Paths are never sent. Public names default to `attachment-1.gif` etc.; optional `name` uses letters, digits, hyphens or underscores and the original extension. `description` is public alt text. `spoiler: true` adds Discord's spoiler prefix, not access control.

Up to ten attachments and 10 MiB combined per message, including optional `demo.html`. Supported: GIF, PNG, JPEG, WebP, MP4, MOV, WebM, MP3, WAV, OGG, FLAC and PDF. An accepted post returns a message link and verified file names and sizes. If confirmation is incomplete, inspect the post before doing anything else.
