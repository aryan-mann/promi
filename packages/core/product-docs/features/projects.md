# Projects

Create a project from the Chats sidebar and enter instructions. Promi saves them as `instructions.md` in a project directory under the shared agents root, and opens a dedicated coordinator chat. Click the project item to talk to its coordinator without automatically opening the right canvas; worker threads appear beneath it, but the coordinator does not have a second sidebar row. The Project tab at the front of the right canvas renders the plan as Markdown and shows the instructions editor and threads before Todo and Workspace. If the user closed it, it comes back from the canvas plus menu. Click the project name in that tab to rename it. The instructions file is authoritative: the project editor reads and revision-safely saves it. Manual file edits can be reloaded instead of overwritten.

## Working together

Keep stable project conventions in `instructions.md`. A coordinator can work directly or split independent work across named threads with clear ownership and an outcome. A thread can send work back for integration without asking you to approve each piece. Ask the coordinator for the combined result.

A `plan.md` is optional. Use it to pick up an unfinished initiative across chats or after an interruption: current objective, owners, blockers, next steps and links. Replace outdated status when something material changes. Don't keep a second transcript. Existing plans stay in place. A thread uses its own `threads/<name>/` folder for deliverables and only needs a local plan when useful. Leaving the project plan and sibling folders to their owners is a convention, not a filesystem security boundary.

For software projects, the **Development project** skill helps find the checkout, normal checks and preview or delivery path. Recheck stale assumptions when evidence changes, not on a timer. Project instructions never grant access, deployment permission or credentials.

## Reporting back

Use `notify` with `to: "project"` from a worker or `to: "parent"` from a [sub-thread](promi://features/sub-threads.md). Promi infers the recipient. Pick an event for its purpose:

- `ready`: the deliverable and requested checks are ready for integration. Include evidence and limits. This requests prompt review, not sign-off or new permissions.
- `blocker`: ask for prompt review when the recipient can unblock work. Ask the human directly when only they can decide or approve.
- `info` (default): leave context without waking the recipient. `progress` is for a material milestone worth reviewing later, not routine updates.
- `completion`: send one final report only after the whole assignment is complete and the human is satisfied or explicitly asks for a report. Don't infer that from another agent, passing tests or silence.

Batched reviews follow fifteen quiet minutes. Prompt reviews, including urgent updates other than passive information, wait for a safe boundary without interrupting ongoing work. A human turn can consume the pending context first. Repeated identical ready, blocker and completion reports are deduplicated. Notifications are attributed to their sender, never a human instruction.

## Closing background threads

Ask the coordinator to preview cleanup. It can count open background, open foreground and archived threads, and show which threads qualify and why others do not. Background is a visibility choice, not evidence that work has stopped. Only the coordinator’s own delegated background threads qualify. A pin, a human visibility choice or title, a snooze, running or queued work, a scheduled return, a pending approval, a reported blocker, an active watch or a managed live session can keep a thread open. Check for unresolved questions and external services such as a demo running in a separate terminal; these may not be visible to Promi.

Review the selected threads together before confirming. Promi checks again and skips changed threads instead of stopping work. Archiving preserves history, files and links. It never signals acceptance or happens automatically on `ready`. Ask the coordinator to undo the batch or restore selected threads it archived. This also requires confirmation and leaves separately archived threads alone. Neither action wakes workers.

## Threads and moves

Start a thread from the project menu or use `notify` with `to: "new"`, `project_id` and `autostart: true` to start work now. Otherwise the new chat waits. See [Chats](promi://features/chats.md) for creation approvals. Project threads are siblings, not nested. A project `/fork` creates a sibling with its own folder. A user-requested move via `this_thread` keeps the transcript and existing files in place. Reopen to change working directory. Moving a sub-thread into a project makes it a project thread. Coordinators, temporary and automation chats can't move.

Project and thread identities are stored independently of folder names. Renaming a project or thread chat title does not rename existing folders. Projects keep a stable sidebar order rather than moving with recent activity; use **Move up** in a project's actions to change that order. Choose **Archive project** in a project's actions to hide its sidebar grouping without removing membership, chats, or files. Restore it under Settings → Workspace → Archived projects. Its direct project link continues to work. Tags remain independent and are never automatically converted into projects. In Activity and Focus, the coordinator and foreground threads are listed separately. Delegated [background threads](promi://features/chat-list.md) only surface there for human input. A project's actions also offer **Snooze**: 1 hour, 6 hours, 1 day, 6 days, 1 week, **Next Monday**, **Next Friday**, or **Custom…**. Weekday choices mean the next strictly future weekday at 9 AM local (today's weekday skips a week); Custom chooses a valid future local date/time. A snoozed project and its eligible threads move into the single bottom, initially collapsed **Snoozed** section, including any pinned duplicates. This is UI organization only: it does not alter child snooze/pin flags, membership or order, pause work, or silence notifications. Expand Snoozed to open the project or explicitly **Unsnooze** it. Focus does not hide that section, and opening/search/direct links never unsnooze implicitly. Independently snoozed threads appear once there with their project name as context. At expiry, the project and children resume their saved order and pin placement, except children with independently longer snoozes. Archived projects/chats and temporary chats remain excluded.
