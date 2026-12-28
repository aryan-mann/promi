# Chat list and navigation

Part of [Chats](promi://features/chats.md).

Home (`/`) opens the latest foreground chat, falling back to Main Chat only when none exists. Open Promi from the Canvas, ⌘J or the Promi button. In **Default** view, the conversation sidebar groups active projects and their threads separately from unassigned chats. Archiving a project hides its group and members there, stops their running work, and cancels their scheduled returns and automatic wake-ups without changing their individual archive flags or file records; restore it in Settings → Workspace → Archived projects.

Use the three icons at the bottom of Chats to switch views. Your choice is remembered on this device.

- **Default** keeps pinned chats, projects and nested threads together in their usual groups.
- **Activity** lists each foreground chat once, including project chats and sub-threads. Chats needing your attention come first, then working chats, then the rest. Each group is sorted by most recent activity.
- **Focus** uses the same order for chats active in the last 6 hours. If none qualify, it shows the last 24 hours instead.

In Default, pinning a standalone chat moves it into the collapsible **Pinned** section above Projects. A pinned project thread appears there too while remaining in its project; project rows themselves are not pinnable. Chat and project actions offer **Snooze** for 1 hour, 6 hours, 1 day, 6 days, 1 week, **Next Monday**, **Next Friday**, or **Custom…**. Weekday choices use 9 AM local on the next strictly future occurrence; today's weekday skips a week. Custom lets you choose a local date/time and rejects invalid or past times. Active snoozes move items out of **Pinned**, Projects, and Chats into a single bottom **Snoozed** section, initially collapsed. Expand it to open items or explicitly **Unsnooze** them; it stays accessible with Focus on, even for old chats. Independently snoozed project chats appear once with project context. The open chat remains in Snoozed: opening it through the sidebar, Search or a direct link does not unsnooze it. Snoozing a project groups its threads there without changing their own snooze/pin settings or stopping background work or notifications. Snoozed items are ordered by upcoming unsnooze time, with project groups kept together. Rows show approximate remaining time, truncated to minutes below 1 hour, hours below 24 hours, days below 7 days, then weeks; 29 hours shows **in 1 day**. Values below a minute show **in 0 minutes**, and exact local deadlines remain available in tooltips. A project's child rows use its deadline or their own longer snooze, without changing stored metadata. Every section heading includes a count, such as **Snoozed (3)**; each project group counts as one item, and counts remain visible when collapsed. Expiry restores normal placement and pins automatically. Archived and temporary chats stay excluded. Per-chat filesystem access is managed through `/chat trust` or model-requested, user-confirmed changes rather than a chat menu. See [Projects](promi://features/projects.md) for coordinator and thread behavior, and [Sub-threads](promi://features/sub-threads.md) for chats nested under a regular chat.

The utility rail has one **Open chats / Collapse chats** control for the Chats sidebar. Beside the Chats heading, the folder-plus button creates a **New project** and the separate plus button creates a **New chat**. The rail’s New chat action remains available when Chats is closed.

## Background threads

When Promi delegates work, the new thread normally runs in the background. Your own chats, project threads you start and forks start in the foreground. Open **Default → Background threads** to inspect delegated work. The section starts collapsed and remembers your choice on this device. The project’s **Threads** tab also groups background work separately. Search and direct links still work. Opening or messaging a thread doesn't change its visibility.

Use a chat’s sidebar actions or **Options** in the open chat to **Bring to foreground** or **Move to background**. The choice follows you across devices and Promi can't override it. Main Chat, project coordinators, temporary chats and automation runs don't have this switch. You can also ask the coordinator to bring a delegated worker into view if you haven't set its visibility yourself.

Background work stays out of Activity, Focus, recent shortcuts, routine unread counts and completion alerts. **An approval or other request for input still appears**, even for a snoozed background thread. Answering it restores the previous placement. Pinning keeps a shortcut in Default; snoozing and archiving keep their usual effects. Visibility doesn't stop work, mark it read or change its access.

On the first update, Promi also groups existing active project workers and nested sub-threads when the original handoff identifies another chat as the sender. Forks, pinned chats, user-renamed chats, snoozed chats and uncertain cases stay in place.

## Search

Open Search with ⌘K (Ctrl+K on Windows/Linux) to search chat titles, descriptions and visible messages. Results display the latest chat title, even when an older title or description matched. Archived chats are included unless you add `-archive`. Add `+2days` for chats active in the last two days, or `-2days` to exclude those recent chats; replace 2 with any positive whole number. Days are rolling 24-hour periods based on the latest visible-message time, not a rename or archive change. Combine filters with text (`release -archive +7days`) or use them alone. Multiple filters all apply; `+7days -2days` selects activity between two and seven days ago. Temporary chats and Main Chat are not included.

## Chat header and details

The chat header shows the title and optional emoji, without the description. Click the title to open the details modal, which retains the description, metadata, and title/description history. The **hamburger** menu groups secondary actions: archive/unarchive, opening a parent chat or thread's project when applicable, and cycling activity expansion. A project coordinator cannot be archived individually from this menu; use project actions instead. These actions remain keyboard-accessible and available on mobile. On mobile, the same button opens Chat settings with model, thinking effort, cost and context usage. Model/details controls move out of the composer into that sheet.

The Chats badge and browser tab title count foreground chats with unread replies and any chats waiting for your input, once per chat. When nothing needs attention, the browser tab shows the app name without a count.

Navigation lives in floating islands. On desktop, the left island holds New chat, Chats, Search, Automations and Settings: hovering a button peeks its panel, and clicking acts (Chats and Search pin their panel open beside the page, pushing the page aside; Automations and Settings open their pages). Hover Settings for direct shortcuts such as Vault, or click Settings for the full page. The right island is the canvas: hover a tab to peek it, click to pin it open for that chat only. The **Promi** tab opens the same Main Chat beside your current conversation. Reopen a closed tab from **+**. In the canvas, **This chat** shows the chat's model, cost, context and actions, and **+** opens anything else. On mobile, open the menu below the message field. Chats and Search float over the conversation; Automations and Settings open their full pages directly. The button on the right opens Canvas. Away from a conversation, use Ask Promi at the bottom. Context actions remain in a horizontally scrollable strip above the mobile composer.

## Promi

Promi (Main Chat) opens beside the current page rather than leaving it: a side column on desktop, a sheet on mobile, from the Canvas, ⌘J or the Promi button, with its full history, live replies, queue, stop and approvals. Expand it to go full screen. It also works inside Settings: **Collaborate with Promi** opens the same conversation beside your settings, and Escape closes it without closing Settings. Nothing from the page you're on, including setting values, is sent unless you type it. Promi's conversation has a soft aurora background so it reads as different from ordinary chats.

Unread replies, including replies to messages from other chats, show as a count (**9+** above nine); **Mark as unread** shows a dot instead. Opening Promi with unread replies shows an **N new** divider where they start and scrolls there. Reduced-motion settings stop the aurora and use still poses for the mascot.

Promi opens as an ordinary chat, with the usual header, chat list and canvas.
