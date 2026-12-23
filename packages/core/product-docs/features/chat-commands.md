# Chat commands

Part of [Chats](promi://features/chats.md).

Commands wait for the current response to finish unless their author explicitly marks them safe to
run immediately. Renaming, display changes and chat debug views can run alongside a response;
compaction, model/trust changes, reload and fork wait. Immediate commands never interrupt a response
or overlap another running command. MCP connection commands still wait because their current
handlers can reconnect or change tools and resources. Plugin authors can declare timing for whole
commands or individual subcommands; see [command timing](promi://plugins/commands.md#choose-when-it-runs).

Use `/chat` to choose a conversation action, or type its subcommand: `/chat name [new name]`, `/chat model [search]`, `/chat trust add <directory>`, `/chat trust remove <directory>`, or `/chat debug`. These replace the former standalone name, model, trust and debug commands. Available actions and argument suggestions come from the active chat.

Use `/display mode simple` for message bubbles only, or `/display mode default` to include reasoning and tool activity. `/display mode` opens a chooser. This choice is saved for that chat, including Main Chat, and does not change its layout. Chats without their own choice use the **Chat display** default under Settings → Personalization → Chat experience. Changing that default clears every chat's own `/display` choice, on all devices. `/compact`, `/fork` and `/reload` remain separate commands.

Type `/umm` when replies get too detailed or full of jargon to follow. It asks for a short, plain-language status update written for someone managing the work rather than doing it: where things stand, what needs a decision, and two or three options for what to do next. Add a note, such as `/umm what does rebind mean?`, to steer the update. If a response is still running, `/umm` cuts in instead of waiting, and the work pauses until the user picks an option. The request shows in the conversation as an **Explain clearly** chip with the note.

## Custom commands

A prompt template is a Markdown file whose name becomes a `/name` command that sends its text. Promi loads templates from `~/.promi/agent/prompts/` (private to Promi), then the shared `~/.agents/prompts/`, then Promi's own; the first file with a name wins, so a user's `umm.md` replaces the built-in `/umm`. Choose **Reload resources** after adding or changing one. The file can start with these settings:

```markdown
---
description: Explain that like I'm new to this
argument-hint: "[topic]"
interrupt: true
---
<quick-message kind="eli5" label="Explain simply">Explain your last reply in very simple terms.
<user-note>$@</user-note></quick-message>
```

`description` and `argument-hint` appear in the command menu. `$@` is everything typed after the command, and `$1`, `$2` are single words; quotes group words and are removed. `interrupt: true` is a Promi setting: sent while a response is running, the command cuts in like Wrap up instead of waiting. Wrapping the text in `<quick-message kind="…" label="…">` shows it in the conversation as a chip with that label (up to 80 characters), plus anything inside `<user-note>`; the model still receives the full text.
