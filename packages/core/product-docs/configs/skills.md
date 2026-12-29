# Skills

`core.skills` manages specialized instruction sets available to Promi chats. Promi loads profile-local skills from `~/.promi/skills`, shared user skills from `~/.agents/skills`, and skills from enabled add-ons. Profile-local skills win name collisions, followed by shared skills and then add-on skills. Optional built-ins come last. An existing skill with the same name takes precedence even when disabled.

Under **Settings → Skills → Optional**, you can view a bundled skill and turn it off or back on. Updates preserve that choice. To use the bundled version instead of a personal copy, move the personal folder outside skill discovery and Reload. Disabling the personal copy does not select the built-in.

The compact list reports identity, enabled state, and whether each skill is user-manageable; a targeted read returns one skill's description. Shared skills may be symlinks whose resolved files remain under `~/.agents`, allowing a shared marketplace checkout to supply them without exposing unrelated filesystem paths.

Use the live config operations to enable or disable only profile-local user-manageable skills. Core-owned and add-on-managed skills retain their ownership restrictions. Shared skills are managed in `~/.agents/skills` and are not edited by Promi's profile settings.

Enabling a skill makes it available to later chat runtimes as defined by the skill owner. When a task matches an enabled skill, read that skill's complete `SKILL.md` before acting.

Search and describe `core.skills` through `settings` (`kind: "search"`, then `"describe"`) before requesting a confirmed change.
