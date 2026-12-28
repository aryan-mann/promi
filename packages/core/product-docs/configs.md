# Promi configuration

Promi exposes configuration as independent resources rather than mirroring Settings-screen sections. Some resources live in `config.json`; others delegate to authoritative stores such as skill frontmatter, trusted-directory JSON, or the security policy database.

## Safe workflow

1. Use `settings` with `kind: "search"` and a narrow query. Plugins appear as `plugin.<id>`.
2. Use `kind: "describe"` with the chosen `key` to get its value, revision and operations.
3. For an additional bounded read, use `kind: "read"` with an operation from the description.
4. Only when the user asks for a change, call `settings` with `kind: "update"`, the `key`, the `operation`, its exact `input`, and the current `revision`.
5. For plugin keys, use `kind: "authorize_plugin"` with the enabled plugin key, field and revision for [private setup and approval](promi://features/vault.md). `request_secret` saves a standalone key without granting access.
6. Wait for user confirmation and the tool result before claiming success.

Every model-requested mutation is runtime-validated, confirmed by the user, and checked for a stale revision before commit. Credential values are never configuration inputs or read results.

If `config.json` or `trusted-directories.json` cannot be read (for example after a hand edit left invalid JSON), Promi runs on protected defaults, never overwrites the file, and refuses changes to it. The app shows the file path and the error with **Try again** (after the user fixes the file) and **Reset to defaults** (keeps the broken copy beside it as `<name>.corrupt-<time>`). Help the user repair the file rather than retrying an update.

## Model availability

Promi checks for newer supported model catalogues at startup and when you choose **Reload**.
Providers may reuse a recently checked catalogue rather than download it again. Cached and bundled
models remain listed offline or when a refresh fails. Newly listed models follow the existing
Settings → Models visibility choices; a large catalogue may require enabling a new model before it
appears in the chat picker. Refreshing does not choose a new model for you. Availability still
depends on provider support, credentials and account access; a refresh cannot guarantee a specific
model. Settings → Models manages authentication separately from configuration resources.

## Focused guides

- [Model Selector](promi://configs/model-selector.md)
- [Compaction model](promi://configs/compaction.md)
- [Dictation](promi://configs/dictation.md)
- [Exact-destination credential routes](promi://configs/credentials.md)
- [Personalization](promi://configs/personalization.md)
- [Security: sandbox, policies, and the judge](promi://configs/security.md)
- [Skills](promi://configs/skills.md)
- [Trusted directories](promi://configs/trusted-directories.md)

Regular chats also have `chat.model`, `chat.thinking`, `chat.title`, `chat.description`,
`chat.tags`, and `chat.archived`. These apply only to the chat invoking the tool and do not
change global defaults. Each accepts a confirmed `set` operation with `{ "value": ... }`;
tags must be existing IDs from `chats_read` metadata. Main Chat has no `chat.*` resources.

The live `settings` search result is the source of truth for which resources exist. Model authentication is not currently managed through this configuration system. Interface appearance is browser-local. [App identity](promi://features/pwa.md) is separately saved by the browser host per address through Settings → App → Name & icon; it is not a `settings` resource.
