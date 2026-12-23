# Data and privacy boundaries

Promi's core, configuration, chats, and files run or persist on the user's machine. This does not mean every operation is offline: model inference follows the selected provider, and enabled tools or plugins may contact external services when invoked. Use live discovery to understand the capabilities currently available.

Conversation context sent for model inference can include visible chat history, system instructions, enabled skill guidance, and the user's personalization document. Treat personalization as model context, not as a private note that remains outside model requests.

## Input channels

Chat messages, response-native reply forms, and answers to `ask_questions` enter model context.
Do not submit credentials or authorization callback URLs/codes through them.

Plugin dialogs such as `ctx.ui.input()` return the answer directly to trusted plugin code, not
automatically to the conversation or model. An auth plugin can forward it to its own auth client
and return only success/failure and expiry metadata. Generic dialogs are not inherently secret-safe:
the caller can still expose the answer by echoing, logging, saving, or returning it. Plugins keep
keys through [saved keys](promi://plugins/credentials.md) instead.

Use an existing host/provider/connection sign-in flow when available; do not assume a dedicated
auth field exists for an arbitrary service. Merely displaying a form inside Promi does not make it
a private credential channel.

## Protected credentials and local state

A profile-wide password protects connection bootstrap. Browser launches require it unless the person starting Promi explicitly turns it off for that launch, and the first terminal launch asks the user to choose one; desktop launches use it only when one has been set. The server stores only a private, salted password verifier; a browser keeps an opaque, HttpOnly login cookie for its session, not the password or hash. Changing the password and restarting Promi invalidates old logins. Tailnet launches additionally check that the connecting device belongs to the server machine's Tailscale account. The login password is entered transiently in the UI and must not be placed in chats.

Promi's protected-credential handling keeps stored credential values out of model-visible tool results, renderer state, transcripts, and sandboxed command environments. Protected credentials may be attached by trusted host code only to approved HTTPS destinations. Configuration and availability reads return metadata rather than secret values. See [credential routes](promi://configs/credentials.md) and the [Bash sandbox](promi://configs/sandbox.md).

The profile's `state/` subtree is a deliberate exception to otherwise private Promi state: it contains structured, non-secret data intended to be shared with assistants, beginning with [local review discussions](promi://features/reviews.md). Trust applies only to that exact subtree, never the profile root. Credentials, chats, configuration, primary databases, and private backups do not belong there.

Filesystem trust, tool policies, sandbox rules, and confirmation prompts remain independent controls. Documentation describes those boundaries but cannot grant access or approve an action.

Temporary chats are durable records hidden from normal chat discovery, not incognito or automatically deleted conversations. Automation runs also create separate durable chats according to their saved visibility setting. See [chats](promi://features/chats.md).

### Older Promi data

Promi does not automatically run old conversation files or install legacy plugin aliases. Offline migration prepares a separate profile without changing the original. Verify that copy before switching; pending work, previous approvals, and machine-bound credentials should not be assumed to carry over.
