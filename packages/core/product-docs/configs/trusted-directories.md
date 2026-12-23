# Trusted directories

`core.trusted_directories` manages global host-directory access available to every chat. It can add one existing canonical directory, change it between read-only and read-write access, or remove it. These are persistent global changes and always require confirmation when requested by a model.

Promi's fixed roots include its workspace and artifact directories, profile skills, runtime manifests, and the shared `~/.agents` root. The shared root is read-only as a whole so skills symlinked from `~/.agents/skills` can resolve into a contained marketplace checkout; the workspace and artifacts subdirectories retain their separate read-write grants.

The profile's uploads directory is a fixed read-only root. All chats can read files in it, including uploads from other chats. The private upload index is not part of that grant. Native file tools and sandboxed Bash cannot write to the upload store; copy an upload to the workspace to edit it.

Machine-level Promi discovery, `~/.well-known/promi`, is readable by default so skills and references from organization-managed plugins can be followed. It is not writable unless the user adds it with read-write access, and is shown with the other included roots in Settings.

Promi also treats every existing absolute directory from its launch-time `PATH` as an implicit read-only tooling root. Common user-local layouts are widened only to the toolchain capsule needed by their wrappers and symlinks, such as `~/.local`, `~/.cargo` plus `~/.rustup`, `~/.bun`, `~/.pyenv`, and the active NVM Node version. These roots are never writable by default and are omitted from file-picker root discovery. Settings → Folders Promi can use lists them under **Included core folders**, alongside built-in roots such as the system temporary directory when it is available. This list is informational, not editable; its folders retain their actual access levels.

Per-chat trust is separate. Use the `chat.trusted_directories` setting (through `settings`) to see this chat's effective folders and to request a chat-specific addition or removal, which the user approves.

For a single file outside trusted roots, `read`, `write`, and `edit` deny by default. Their denial can offer an explicit one-time approval request for that exact call; the user must confirm it, and no directory becomes trusted. A one-time `write` can replace a regular file or create one beneath an existing directory and shows its complete bounded content in the confirmation. Some private product files and virtual documentation are not eligible. Other filesystem tools do not gain this exception.

Filesystem tools enforce read versus write access. Sandboxed Bash uses the same trusted roots while sandboxing is enabled; turning the sandbox off removes Bash's trusted-folder limit.

Use `settings` to search for and describe `core.trusted_directories` before requesting a global mutation.
