# Skills

A skill is written instructions Promi reads when a task matches its description: a house writing
style, a code review checklist, how the team writes release notes, which tools to use for a job. It
contains no code, so it is the safest kind of plugin.

**Good for:** repeatable ways of working, team conventions, explaining a plugin's own tools.
**Ask Promi:** "Make a plugin with a skill for how we write incident summaries."

## How to add one

Create `skills/<name>/SKILL.md` in the plugin:

```markdown
---
name: incident-summary
description: Write incident summaries in the team's format. Use when the user asks for an incident summary, postmortem or outage write-up.
---

# Incident summaries

1. Start with one sentence: what broke, for whom, and for how long.
2. Then sections: Impact, Timeline (times in UTC), Cause, Fix, Follow-ups with owners.
3. Keep it under one page. Ask for missing times rather than guessing.
```

- `name` matches the folder name: lower-case words joined by hyphens.
- The `description` decides when Promi uses the skill. Say what it is for and the requests that should
  trigger it.
- Keep the body short and specific. It can refer to other files in the skill's folder, which Promi
  reads when needed.

A plugin with only skills needs just `plugin.json` and `skills/` ([building](promi://plugins/building.md));
leave out the code package. When a plugin has [tools](promi://plugins/tools.md), add a skill that
names them and says when to use each one.

## Limits

- Skills load while the plugin is on and reach open chats after activation or Reload.
- Only folders directly under the plugin's `skills/` are read; an invalid skill is skipped without
  affecting the rest of the plugin.
- A user can also keep personal skills without a plugin; see [Skills](promi://configs/skills.md).
