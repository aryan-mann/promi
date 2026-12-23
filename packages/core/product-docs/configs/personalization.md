# Personalization

`core.personalization` is the user's own Markdown notes and standing preferences (Settings → Profile → Personalization). Every chat sees them; only Main Chat can read or change them through `settings`.

- `settings` `kind: "read"` with `get` returns the complete notes and their revision.
- `kind: "update"` with `replace` and `{ "content": … }` writes the complete notes. It needs the user's confirmation and fails if the notes changed since they were read.

Keep unrelated handwritten text and frontmatter exactly. Add only facts or preferences the user stated or confirmed. Confirmed findings from the user's own connected accounts go under a "From your accounts" section with their sources.
