# Transcripts and storage

Pi Durable owns conversation history and pending work in `conversations.v1.sqlite`.
`SessionStore` owns product metadata such as chats, titles and links in `promi.sqlite`.
A chat's identity is its product row ID. See [Application runtime](promi://dev/application-runtime.md) for
storage ownership, compatibility and recovery.

Linked chats (`v:` IDs) use the same product metadata with an additive `chat_surfaces` binding but no Pi conversation. The original non-secret target label is for the host approval prompt, not the editable chat title. Keep provider references and source digests out of chat projections and model context. Unlink cascades to the binding, not the provider resource. See [plugin surfaces](promi://dev/plugin-surfaces.md).

The renderer reads the live transcript from the attached ChatSession. For direct chat navigation
it can request a bounded trajectory before attaching. Older transcript items and compaction
summaries are fetched on demand. The core owns all transcript projection and visibility rules.

New deferred waits require a short presentation title at the tool boundary, separately from their full reminder. Stored titles remain optional for backward compatibility. Database v27 adds a nullable `deferred_waits.title` column; old reminders/repeats are preserved and remain untitled. Delivery escapes the title into the XML envelope, and scheduling/listing exposes it through the wait tool. No live database repair or retrospective model call is needed.

Thread visibility is an additive `chat_visibility` row (`visibility`, `set_by`), written atomically with chat metadata and deleted with the chat. Older builds ignore it. The native startup pass `thread_visibility_v1` checks only the first four entries of eligible unclassified project workers and nested sub-threads, before work resumes. An attributed initial `promi.handoff` is required. Never infer authorship from a title or a copied fork history. `app_metadata` records the completed pass in the same transaction as the defaults. No transcript, permission, read receipt or schedule changes.

Database v29 adds `chat_resources` (one row per chat link, ordered by `position`, unique per `chat_id` and `uri`, deleted with its chat). `SessionStore.patch(id, { resources })` replaces the list atomically; rows that no longer validate are skipped on load without hiding the chat. Product metadata includes `resources` only when the list is non-empty, so older clients ignore it. The upgrade only creates the table, and Promi keeps the usual `promi-v28-before-v29-*.sqlite` copy under `backups/database/`. Rolling back to a build before v29 needs that copy (for example with `database-restore`), because older builds refuse a newer database version; doing so loses links set since the upgrade.
