# Chat emoji and links

Part of [Chats](promi://features/chats.md).

## Chat emoji

A chat can have one optional emoji or other single visible character, shown before its title in the sidebar and chat header. Click the chat name to open its details, then paste a character into the Emoji field; clear it or choose Remove to show none. Promi rejects text, invisible characters, and more than one character.

The assistant may choose an emoji while organizing a chat. Once you set or remove one, your choice is kept and later assistant updates do not change it. A forked chat starts with its source chat's emoji.

## Chat links

A chat can keep a short list of live links for its current work, such as an open pull request, a doc being edited, a dashboard, or a generated report. When the list is not empty, a **{n} links** button appears above the composer. It opens a small popover; web links open in a new tab and local files open in the canvas. It is keyboard-accessible, works on mobile, and updates as soon as the assistant changes the list, even mid-turn.

The assistant maintains the list through `this_thread`: `operation: "read"` returns it, and `operation: "update"` with `links` replaces the whole list (an empty list clears it). Each link has a `title`, a `description`, and a `uri`:

| Limit | Value |
| --- | --- |
| Links per chat | 12, each `uri` unique |
| `title` | 1 to 100 characters, one line |
| `description` | 1 to 300 characters, one line |
| `uri` | Up to 2,048 characters: an `http`/`https` URL without embedded credentials, or an absolute local path, either plain (`/home/me/report.md`) or as a `file:///…` URL for this machine. Promi stores a `file://` URL as its plain path. Relative paths are rejected |

Promi rejects an invalid list as a whole and leaves the previous one unchanged. The assistant is guided to keep only links that are relevant to the work now, to update or remove stale ones, and not to repeat the list in its replies. Links are stored with the chat, survive restarts, and are copied to a fork. Each row has a light red **×** that removes that link at once, without a confirmation; the assistant is told to read the list before replacing it and not to add back a link you removed unless you ask. To add or edit links, ask the assistant.
