# Credentials Vault

**Settings → Access & safety → Vault** stores named keys in an encrypted file on this Promi server.
Create a recovery password, save a key such as `cohere.api_key`, then select it in a credential-aware
field. Autocomplete selects the complete reference `{{cohere.api_key}}`; it never copies the value.
Each entry has a name, private value, optional description and compatibility hint tags. Hints can
match a name or a tag; they are suggestions, not permissions. Keep secrets only in Value, not in
names, descriptions or tags. Use the **…** menu beside a saved reference to copy it, edit its
details, replace its value, delete it, or review its approved uses. You can revoke uses without
deleting the value or its hints.

The **Hugging Face** preset in **Add key** suggests `huggingface.api_key` for [model downloads](promi://configs/dictation.md). It grants no plugin hosts or download permissions. Choose the saved reference separately where you want to use it.

## Private entry

Type values only into the masked Vault form. If you ask Promi to save a key, `vault_request` opens
that private form and returns only saved/cancelled status and the reference. Never put a password
or key in chat or tool arguments. Private forms are not restored as drafts and their values are not
kept in browser storage or a Query mutation cache.

Remote entry requires authenticated HTTPS. Plain HTTP is permitted only at the local loopback
address. This Vault password is separate from the browser-login password.

## Set up a plugin from chat

For an enabled plugin with a saved-key field, ask in chat to connect it or reapprove it.
Use `settings` to describe the plugin, then `kind: "authorize_plugin"` with the same `key`
(`plugin.<id>`), its declared `field` and the current `revision`. The private card can set up
or unlock Vault, suggest a saved key, or create one. Review the plugin, key, field, destination
and all HTTPS hosts. Adding hosts changes the key's permissions for every approved plugin that
also declares those hosts. Declining access doesn't delete a key you chose to save.

Saving a key alone (`request_secret`) doesn't approve it for a plugin. An unchanged key can be
approved again without reloading. Changing the selected key may be pending; wait for the result.
Ready means local permission, not a successful remote login. After a restart, unlock Vault.
Unchanged plugin approvals resume without choosing the key again. Older approvals may need one
more confirmation. If status says approval is required, review the plugin and destinations first.
Never copy a secret into chat or a tool call.

## Unlock and recovery

In the packaged Mac app, **Create Vault with Keychain** generates a recovery code. Save it outside Promi before confirming. The code works in the recovery password field and is essential if you lose Keychain access. Existing Vaults can enable Keychain by confirming the current password. The native app stores an encrypted copy in the profile protected by the Mac login Keychain. Use Touch ID where available or confirm locally. Removing Keychain unlock requires your recovery password or code. Remote login passkeys cannot decrypt a locked Vault. The running core shares unlocked credential use across its clients.

The recovery password decrypts the vault; Promi cannot recover a forgotten password. Keep it safe
and back up the encrypted vault with your private profile. No environment variable is needed.

### When Vault locks

Unlock Vault and open **Auto-lock** to choose **5 minutes** (default), **30 minutes**, **1 hour**, **8 hours**, or **Until Promi restarts**. The setting applies to this server across devices. Private changes and interactive credential use restart the timer. Reading metadata, ordinary chat and background OAuth refresh do not. Closing a browser tab does not lock the server.

Auto-lock blocks named keys and new sign-ins, but already connected OAuth services can still use and refresh their own credentials in memory. To stop them too, choose **Lock all**, even if Vault already says **Locked**. Without an active service the button says **Lock**. Restarting Promi always locks Vault and stops these authorizations.

Manual lock stops new credential use immediately. An external request already started cannot be undone by locking. Changing the Vault
while a request is in flight may withhold its result and require a manual retry; reapproving a key
never restores an older revoked request.

You may enroll a passkey or security key when your browser and authenticator support WebAuthn PRF
encryption. Native biometric/PIN/device-password verification releases actual decryption material;
it is not merely a successful sign-in flag. Enrollment verifies a round trip before saving. It may
prompt several times and replaces the previous hardware enrollment. Support depends on the browser,
OS and authenticator. Passkey encryption needs a secure browser address; the Mac app offers Keychain or password unlock. Password unlock remains the independent recovery path. Passkeys are tied to
the enrollment host name, so a different Promi address may require password unlock and re-enrollment.
Real hardware/platform acceptance must be checked before relying on that unlock method.

## Allowed hosts

Each saved key has a list of **allowed hosts**: the only places a plugin can have Promi send it, over
HTTPS. Use exact hosts (`api.example.com`) or `*.example.com` for any subdomain. A key with no hosts
can't be used by plugins. Edit them from the key's **Edit details**, or use **Allow on …** next to the
key in a plugin's Settings when the plugin needs a host the key doesn't allow yet. Removing a host
takes effect on the next request. Model provider keys don't use this list.

## Where references work

References are supported only by explicitly credential-aware fields and backend consumers. This
includes dictation: choose a service and its API key in **Settings → Voice**. Voice mode stays
hidden while that key is unavailable or the Vault is locked. No environment variable is used.
Other plugins may use the [generic private API](promi://plugins/credentials.md).

Selecting the key authorizes that plugin field at that exact endpoint. Promi makes the request and
adds the key privately; the plugin receives response data, not the key. A stale Settings page cannot
approve a different source/destination than the one displayed. Redirects are
not followed. After changing the endpoint, select the key again to approve its new destination.
Replacing a saved value removes plugin approvals. Choose the key again for each plugin that should use the new value. Model-provider key rotation is unchanged. Deleting and recreating the same name does not restore
old permissions: select it again to approve its new identity.

### Model providers and HTTP connections

Supported model-provider settings have a separate Vault key selector: OpenAI Responses, Anthropic
Messages, OpenRouter's supported OpenAI/Anthropic routes, Mistral conversations and TypeSafe
classification. Review the displayed provider and exact destinations before choosing a key.
Unsupported models, custom endpoints/transports and subscription/OAuth paths do not gain Vault
access. A selected locked, missing or revoked key never falls back to the previous credential.

[Connections](promi://connections.md) stores MCP OAuth sign-ins privately in the same Vault. These are not named keys: use **Sign out** on the connection to remove its saved login. An older sign-in in the OS keychain or an adapter file stays there, unused. After restarting Promi, unlock Vault in your browser to resume enabled OAuth services. Manual lock withdraws their tools. Older Promi builds may not open Vault after you change auto-lock or save an OAuth sign-in. Keep a secure backup before upgrading. An unrelated, previously saved MCP API-key selector still blocks that connection.

A reference is not permission or a template language. Ordinary prompts, text fields, JSON, legacy
API-key inputs and model-facing MCP arguments do **not** expand it. Choose a key through the
supported selector instead. Existing provider/OAuth stores, environment-based Bash routes and
external password managers are not silently migrated or encrypted. A model-facing secret-resolution
call is never a substitute for a supported private adapter.

## Limits

The vault encrypts values, names, descriptions, hint tags and bindings; references saved elsewhere
remain non-secret text. A metadata match or saving a new key never approves its use.
There is no reveal/export-values endpoint. Promi drops its owned unlocked state on lock; JavaScript
cannot guarantee physical memory zeroization. This is not protection against a compromised OS,
administrator or malicious installed Node plugin. Keep plugins and your server account trusted.
POSIX private-file support is implemented. Windows Vault storage remains disabled pending native
ACL/NTFS verification; real hardware unlock needs separate acceptance. There is no plaintext fallback.
