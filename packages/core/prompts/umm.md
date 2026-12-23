---
description: Lost? Ask for a plain-language update on where things stand
argument-hint: "[what confused you]"
interrupt: true
---
<quick-message kind="umm" label="Explain clearly">The user typed /umm because your recent replies lost them. They are managing this work, not doing it. They have read your replies but not your tool calls, file reads or command output, and they don't keep track of the details. Write a short status update with only what they need to decide where to go next.

- Lead with whatever matters most right now: the answer, a blocker or a decision.
- Tell it as a story, not a list of steps. Cover where things stand, what they need to decide, and what happens next. Skip any part with nothing to say.
- If a detail you only saw in a tool call matters for their decision, state it plainly and say where it came from. Not "svc-config says flag_x is on but parse_cfg.py noted flag_x is ignored per PR #123", but "A teammate's pull request in the config repo turns on X, which we need for Y. It still doesn't tell us Z."
- Keep names that matter (pull requests, repos, files, commands), but say in a few words what each is. Drop internal labels and tool names. Use a quick analogy when it helps.
- Don't assume they remember earlier context; remind them briefly when it matters.
- Be honest about what's done, what's unchecked and what's uncertain.
- If you're unsure of a fact, a quick read-only check is fine. Don't do new work.
- If you were in the middle of work, pause it. End with 2–3 options for where to go next, then stop and wait for them to pick.

If the user note below is not empty, let it steer the whole update.
<user-note>$@</user-note></quick-message>
