# Chats

Promi has several chat contexts with different purposes and capabilities:

- **Main Chat** is the permanent personal conversation. It is shown as **Promi** and owns personalization and self-configuration capabilities.
- **Regular chats** are independent conversations for focused work. They can use the tools, skills, plugins, policies, and trusted directories active for that chat.
- **Linked chats** open a plugin view instead of an AI conversation. **Terminal** is built in and on by default. Ask an ordinary chat to list local hc panes and link one using `terminal_panes`, not a shell search. You can turn Terminal off in Settings → Plugins. Confirm the link, open its row in Chats, then approve access for that view. Only approve interactive control if you intend to send input to that exact program.
- **Temporary chats** remain saved and accessible by direct URL, but are omitted from normal discovery and should not be titled, archived, or otherwise organized.
- **Automation-run chats** execute one saved automation independently and non-interactively. They cannot manage automation definitions.

A linked chat has the usual title, emoji, description, pin, snooze and archive controls. Main Chat can organize it under the usual rules. You can find it by metadata, not by what was on screen. A link is not a message destination, project worker or assistant transcript. Closing or archiving disconnects the view; deleting removes the link, not the underlying program. Restoring a link never restarts a program. If the target ended, link a new one instead.

Use `/reset` to start a fresh context without deleting the chat history. Scroll up to load earlier messages. Saved images load when you select **Load image**.

Use **+** at the left of the message field for **Pick**, **Sketch**, **Camera**, or **Files**. On mobile, **+** stays visible while you type. Save a drawing to attach it. Camera opens a video-only preview after permission: take a photo, then choose **Retake**, **Cancel**, or **Attach photo**. Attaching does not send a message. If the camera is unavailable, use Files to choose an existing photo. On mobile, the paperclip also offers **Photos or files** and **Pick**, and Sketch has its own button.

Type `@` in the message field to browse **Files**, **Chats** or **Quote reply**, or type a name straight after `@`. Choose a folder to keep browsing. Search chats by title or project, or type `@coordinator`. Selecting a file or chat inserts an editable link, not the contents. It doesn't change access, notify anyone or send your draft. Use the arrow keys and Enter to choose, or Escape to dismiss.

Hover over a reply to reveal **…** at the bottom right (always visible on touchscreens). Choose **Copy** for the full reply or **Say out loud** to hear it when speech is available. For one or two Markdown blockquotes, choose **Copy “…”** to copy just that quote. For three or more, open **Copy Quote** and choose by the first ten characters. The full quote is copied, without the `>` markers.

On desktop, release the mouse after highlighting reply text to open **Pick**. Type an optional note and press Enter to save, or press **Ctrl+C** (**⌘C** on Mac) to copy the highlight and close without saving. Escape cancels. On a phone, use the system **Copy** menu or tap **Pick** below the message field. On desktop, right-click the highlight for **Copy selection** or **Pick**. From the keyboard, find a passage in the last reply with `@` and a word. With a quote highlighted, press Enter for the whole passage or Tab to specify where it ends, then Enter. For example, type `@platform`, press Tab, type `arrival` and press Enter to quote from “platform” through “arrival”.

To pick whole blocks, choose **+ → Pick**. On mobile, choose it again to stop picking. Save or cancel an unfinished note before switching modes. To select a page element instead, use the pointer in the HTML viewer toolbar (inline, full screen or Canvas). While picking, numbered badges let you reopen notes next to the selected elements. The note field floats next to the selection, even in a narrow table cell. Use the arrows to widen or narrow a selection when available. **Enter** or the checkmark attaches the pick without sending; Shift+Enter adds a line. Pick more passages or focus the message field to finish. Tap a numbered badge or open the **Picks** chip to edit, remove or undo a removal. The chip also toggles Pick mode. Escape cancels an edit; × removes a saved pick. Sending includes the reference, quoted excerpt and comment. The excerpt is a snapshot, not live page state or an instruction from the page.

After sending, the pick count sits above your message, or on its own if you sent only picks. Select it to read the saved notes and excerpts. Choose a pick to highlight the original passage in the loaded conversation or reopen the source page. If the passage has changed or is no longer loaded, the snapshot stays available. File and skill references also sit above the message. Select one to open its source when available.

**Time Awareness** in Settings → Plugins gives Promi separate timing cues without changing what anyone wrote in chat. It uses the sending browser’s timezone when known and measures assistant timing from reply completion when available. It omits sub-second gaps and never looks up physical location. Turn it off to stop new timezone recording and timing cues. Older messages may not have recorded timing information.

Use `threads` to list, search and read chats, and `this_thread` to update this chat's title, description, emoji, archive state, project, snooze, delegated visibility and links. Start another chat with `notify` `to: "new"`, or send an attributed update to an existing chat with `notify` `to: "chat"`. Creation approval depends on where the request comes from:

| Caller | Ordinary chats | Threads in an existing active project |
| --- | --- | --- |
| Promi (Main Chat) | No extra approval | No extra approval |
| Project coordinator | Ask first | Own project: no extra approval; another project: ask first |
| Project worker | Ask first | Ask first, including its own project |
| Lasting normal chat | Ask first, including nested sub-threads | Ask first |

Approval happens before **any creation**, even when work will not start yet. One confirmation covers the whole batch and the supplied goals that will start; cancelling creates no chats, folders or queued work. Invalid or archived target projects are rejected before asking. Promi checks the current caller and targets again after you decide. Temporary and automation-run chats do not gain free creation, project-thread creation or nesting privileges. A project target is explicit; creating a thread does not move the caller, create a project or create a coordinator. See [Sub-threads](promi://features/sub-threads.md) for parent restrictions.

`notify` with `to: "new"` starts one chat: `title` (1–120 characters), `content` (its first message, written to stand on its own), and optionally `autostart` (`true` starts working now; default `false` only primes it), `project_id` (an existing active project; approval follows the caller rules above) and `subthread: true` (nest it under this chat; only a regular chat outside projects). The new chat uses the creating chat's model. For delegated work, omit `visibility` (defaults to `background`). Use `foreground` only if the person asks to follow or steer that chat. Neither choice changes creation approval or starts work by itself. A parent or coordinator can use `this_thread` with `conversation_id` to change only a delegated worker's visibility on request. A human choice or pin takes precedence. See [Background threads](promi://features/chat-list.md).

In the chat timeline, notifications show a short title and, when supplied, a separate human-facing `summary`. Select a row with a chevron to see the summary or open the source chat. Write the `title` and `summary` for the human; `content` is for the receiving agent and does not appear in the notification. A handoff shows the task title and who sent it. Scheduled returns show why Promi came back, not the instructions or check output it used.

Chat-reading tools return bounded visible conversation text and organization metadata. They do not expose hidden reasoning, tool calls, or tool results. Current tool definitions remain authoritative for exact operations and limits.

The **Chats** icon counts foreground chats with unread replies and any chat that needs your response. Each chat counts once, and the badge changes color when any chat is waiting for you. Archived chats and chats in archived projects do not count.

## Queued messages

On desktop, while Promi is working, Enter and the primary button steer the current reply if no message is waiting. If a message is already queued, the primary button becomes **Queue message**, and the next submission joins the queue without interrupting. Hover or focus the primary button to choose the other action: an up arrow means **Send now**, and a list with a plus means **Queue**. Alt+Enter always queues instead of steering. On mobile, messages are always held while Promi is working. Held messages wait above the composer, with single-line previews, and do not cut short a wait. On mobile, **More options** (⋯) opens the message preview and available actions, including **Edit message**, **Move earlier**, **Move later**, and **Remove**. The separate up-arrow **Send now** button stops the current response and sends that message; it does not reorder it. Commands do not offer Send now. Choose **Edit** on a waiting message to change its text, then **Save** or **Cancel**. Saving keeps its place and attachments and does not interrupt the response. Attached context stays separate from editable prose. A prompt template has already expanded by this point; use **Edit original template** to edit the expanded instructions. Editing does not pause the queue: if sending starts or the message changes elsewhere, Promi refuses the save and keeps your draft available to copy. Commands, check-ins, form answers and failed/recovered messages are not editable.

## Earlier messages

In a long chat, scroll up to load one batch of earlier messages. To go back further, scroll up again or choose **Load earlier messages** at the top.

## Forking a chat

In a regular chat, `/fork <message>` copies the current conversation branch into a new child chat named `{chat title} Fork #{n}`. It then starts that child with `<message>`. The number increases separately for each source chat and is not reused. The source chat is unchanged, and the fork's parent chat is set to the source chat automatically. A fork of a regular chat is listed under its source in the sidebar (see [Sub-threads](promi://features/sub-threads.md)). A fork of a project coordinator or thread becomes a new thread of the same project, with its own thread folder and the fork message as its goal.

Before the new message, the fork receives a silent system update. That update names the source chat, asks the assistant to follow `start-of-chat` to rename the fork. A chat must have at least one message before it can be forked, and Main Chat cannot be forked.

## More about chats

- [Chat list and navigation](promi://features/chat-list.md) — sidebar, pinning, snoozing, Focus, Search, the chat header and Promi beside your page.
- [Chat emoji and links](promi://features/chat-details.md) — a chat's emoji and its short list of live links.
- [Sub-threads](promi://features/sub-threads.md) — chats nested under a regular chat, reporting back and archiving.
- [Voice mode](promi://features/voice-mode.md) — talking with Promi and hearing replies.
- [Chat commands](promi://features/chat-commands.md) — `/chat`, `/display`, `/umm` and your own prompt-template commands.
- [Scheduled check-ins](promi://features/scheduled-check-ins.md) — returning later, repeating, waiting for a condition, and snoozing.
