# Settings

A plugin can add a form to Settings → Plugins so the user can change how it behaves: a limit, a
default, a project name, a model to use. Promi draws, validates and saves the form; the plugin's code
reads the saved values when Promi binds the approved plugin.

Open a plugin’s settings from its row in **Settings → Plugins**. **Configuration** contains its
settings form; **Access** lists its remembered page approvals with a **Revoke** action. Plugins
without configurable fields still have settings so page access can be managed.

**Good for:** anything the user might want different from the default.
**Ask Promi:** "Let me set the maximum number of open tasks in Settings."

## Set up from chat

Ask, for example: **"Turn on my dictionary plugin and let me approve its key here."**
Promi uses the `settings` tool: it describes `plugin.<id>` to find its declared settings, then
asks you to approve the exact change (`enable`, `disable` or `configure`). For a saved-key field,
first enable the plugin and set any destination options. Then use `settings` with `kind: "authorize_plugin"`,
`key: "plugin.<id>"`, the declared `field` and current `revision`. The [private card](promi://features/vault.md)
lets you unlock, create or choose a key and approve the required hosts. To clear a key use `configure`
with an empty string. Never put a key or password in chat or in setting values.

Wait for the result in the asking chat. For settings that keep the same tools and resources,
new and idle chats can use the change immediately. Each busy chat picks it up on its own next
turn, even if another chat is still working. Access can be revoked immediately, so a call
using the old settings may be refused. Loading code or changing shared tools or resources can
still require a quiet moment. Confirming that you want a plugin on also approves its code.

## How to add them

Add `configuration` to `plugin.json`'s `extensions["com.promi"]`
([building](promi://plugins/building.md#manifest)). Each plugin has one form:

```json
"configuration": {
  "schema": {
    "type": "object",
    "properties": {
      "maxOpen": { "type": "integer", "title": "Open task limit", "description": "Most open tasks at once.", "default": 20, "minimum": 1, "maximum": 500 },
      "style": { "type": "string", "title": "Summary style", "description": "How much detail summaries include.", "enum": ["short", "detailed"], "default": "short" },
      "showDone": { "type": "boolean", "title": "Show finished tasks", "description": "List finished tasks too.", "default": false }
    },
    "required": [],
    "additionalProperties": false
  }
}
```

In a native plugin factory, read the validated values with `host.settings()`.
Promi supplies the schema defaults and stores the user's overrides in the profile's plugin settings.
When changes apply, Promi binds the plugin with the updated settings.

- Each setting is a `boolean`, `string` (optionally with `enum`, `minLength`, `maxLength`), `integer`
  or `number` (optionally with `minimum`, `maximum`, `multipleOf`), and **must** have `title`,
  `description` and `default`. A string with `"format": "model-ref"` shows a model picker and stores
  `provider/model`.
## Settings without code

A plugin with no code package (for example only pages or a stylesheet) can still have a form. Declare the form in
`configuration.schema`. Promi keeps the values in its own settings. Use it to let the user turn one part
of the plugin on or off: a contribution with `"enabledBy": "<setting>"` is offered only while that
boolean is on (its `default` applies until the user changes it).

```json
"extensions": {
  "com.promi": {
    "configuration": {
      "schema": {
        "type": "object",
        "properties": {
          "trajectoryViewer": { "type": "boolean", "title": "Trajectory viewer", "description": "Open .trajectory.json files as a timeline.", "default": true }
        },
        "required": [],
        "additionalProperties": false
      }
    },
    "contributions": [
      { "id": "trajectory-timeline", "kind": "fileViewer", "title": "Trajectory",
        "fileSuffixes": [".trajectory.json"], "entry": "./com.promi/ui/trajectory.html", "enabledBy": "trajectoryViewer" }
    ]
  }
}
```

When the setting is off, the viewer, panel or sidebar page disappears at once and files open the
normal way; the rest of the plugin keeps working. `enabledBy` must name a boolean in this form, or
prepare refuses the plugin. Pages themselves cannot read settings. Each part the user may want
separately should get its own boolean.

## Labels and passive availability for choices

A field with `hidden: true` stays out of the Settings form without removing saved values. A plain string field can declare `providerModels` to show the model picker for a separate provider enum. The provider determines the listed models; the first listed model acts as the default.

A plain string `enum` (not `model-ref`) may add `enumOptions` keyed by its existing enum values: `description` shows documented details below the label, and `hidden: true` keeps a legacy option out of new selections.

```json
"enumOptions": {
  "auto": { "label": "Automatic", "autoFrom": ["cloud"] },
  "cloud": { "label": "Cloud service", "requiresEnv": ["SERVICE_API_KEY", "SERVICE_KEY_ALIAS"] },
  "local": { "label": "Local (future)", "disabledReason": "Not implemented yet; nothing is downloaded." }
}
```

`requiresEnv` means **any** listed environment variable must contain a nonblank, syntactically
usable value (not a variable-name placeholder, CR/LF or an oversized value). `disabledReason`
always disables that choice. `autoFrom` names credential-gated choices in priority order; its
status reports the first available label, but does not implement selection for the plugin.
Automatic entries cannot reference themselves or other automatic entries. Every metadata key
must belong to the enum. These checks do not validate accounts or grant consent.

The host exposes only `configurationAvailability[setting][choice] = { available, message }` with
non-secret status/reasons. Settings disables unavailable choices and displays why; a previously
saved choice remains selected if it becomes unavailable. New unavailable selections are refused,
but existing values and unrelated edits remain intact. The plugin must independently enforce
availability on execution; UI disabling is not an authorization boundary. No network request,
recording, model download or subprocess is permitted as part of this metadata's evaluation.
Never put a credential value in labels, metadata, messages or settings.

An option may also declare `credentialSetting`, naming a declared `format: "secret-ref"` field.
A complete configured reference in that field can satisfy its passive configuration check instead
of `requiresEnv`. This does not resolve a secret or prove unlock, account access or a usable grant;
the private consumer must still enforce those on execution. It is shared field metadata, not
provider-specific renderer logic. Clearing a reference is explicit; a consumer must never silently
fall back to environment credentials when a selected Vault binding is unavailable.

Options may additionally set `requestCredential: true` with `credentialSetting` to remain
configurable without environment setup. This means the consumer can ask the human to choose a
Vault key, not that a key exists or access is approved. Such request-only availability is excluded
from automatic readiness. A selector-dependent reference never identifies an Auto destination.

## Key settings

Use `"type": "string", "format": "secret-ref"` for an API key, never an ordinary text field. Give it
an empty default and one destination: a fixed `credentialEndpoint`, `credentialEndpointSetting`
naming another plain string field, or `credentialTargets` mapping a plain enum setting's cases to a
fixed `endpoint` or `endpointSetting`, with optional case-specific hints. Destinations are exact
HTTPS URLs without credentials, query or fragment. The picker saves only `{{key.path}}`; choosing a
key approves that plugin version, field, destination and saved key. Changing the destination asks
the person to choose again, and deleting and recreating a key name doesn't restore the old approval.

```json
"apiKey": {
  "type": "string", "title": "API key", "description": "Choose a Vault key for this destination.",
  "format": "secret-ref", "default": "", "keyHints": ["service.api_key"],
  "credentialEndpoint": "https://api.example.com/v1/lookup",
  "credentialHosts": ["uploads.example.com"]
}
```

`credentialEndpoint`'s host plus the optional `credentialHosts` are the hosts the plugin needs the
key for. Settings shows when the chosen key doesn't allow all of them, with a button to add them.
`credentialAuth` (optional) says where the key goes; see [plugin API keys](promi://plugins/credentials.md).

`keyHints` optionally narrows the first suggestions by key name or hint tag. Omitted hints or `["*"]`
offer any saved key. The person can still show all keys or type another reference; hints never let a
plugin list or read keys. Values stay private: never in settings files, tool arguments or results,
or browser storage.

A tool uses a field named `apiKey` through `credentialFetch` and `credentialStatus` from
`@promi/runtime/plugins`: Promi attaches the key and sends requests only to hosts both the plugin
and the key allow. See [plugin API keys](promi://plugins/credentials.md). Model providers, MCP and OAuth have
their own key handling; never pass a reference as a literal key, set environment variables or
invent keys to imitate them.

## Limits

- Never store secret values such as API keys in settings. They are plain files; complete Vault references are non-secret metadata.
- The form is generated from the schema; a plugin cannot draw its own Settings page. For a richer
  view, use a [sidebar page](promi://plugins/sidebar-pages.md).
