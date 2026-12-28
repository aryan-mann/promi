# Plugin API keys

A plugin can call a service with the person's API key **without ever seeing the key**. The person
saves the key in Vault and approves it and its hosts in a [private chat card](promi://features/vault.md)
or plugin Settings. The plugin makes ordinary `fetch` calls through Promi; Promi adds the key inside Core and
streams the response back.

**Good for:** a tool that calls a web API with the person's own key (a reader, a search API, an
upload or streaming API).
**Ask Promi:** "Build a plugin with a tool that looks words up in the Example Dictionary API using my key."

## The three rules

1. **The plugin never sees the key.** Promi attaches it to each request.
2. **The key decides where it can go.** Each Vault key has a list of allowed hosts. Promi sends it
   only over HTTPS to those hosts.
3. **The person decides which plugin may use it**, by explicitly approving the key for that plugin.

The plugin also says which hosts it needs. Settings shows when the chosen key doesn't allow all of
them, with a button to add them to the key.

## Declare the key setting

Add a string setting named `apiKey` with `"format": "secret-ref"` ([settings](promi://plugins/settings.md)):

```json
"apiKey": {
  "type": "string", "title": "Example API key", "description": "Optional. Saved in the Vault.",
  "format": "secret-ref", "default": "", "keyHints": ["example.api_key"],
  "credentialEndpoint": "https://api.example.com/",
  "credentialHosts": ["uploads.example.com"],
  "credentialAuth": { "header": "x-api-key" }
}
```

- Only the field named `apiKey` can be used this way, one per plugin.
- The hosts the plugin needs are `credentialEndpoint`'s host plus `credentialHosts` (up to 32).
  Use exact hosts, or `*.example.com` for any subdomain (not `example.com` itself). No ports, paths
  or patterns.
- `credentialAuth` says where Promi puts the key: `{ "header": "x-api-key" }`, a header with a
  prefix (`{ "header": "Authorization", "prefix": "Token " }`), or a query parameter
  (`{ "query": "key" }`). Default: `Authorization: Bearer <key>`. Settings shows it. It's fixed in the
  manifest rather than chosen per request, so a plugin can't put the key somewhere an approved
  service would pass it on (for example inside a URL a reader service then fetches).
- `keyHints` suggest matching saved keys by name or tag. They don't grant anything.
- After a restart, unlock Vault. The approval still applies to the same plugin installation,
  contents, settings and destinations. A rebuild alone does not change a bundled plugin's identity.
  If those details change or the key value is replaced, review access and approve again.

## Use it from a tool

Call these from a tool's `execute`, passing its `api` and `context`:

```js
import { CredentialUnavailableError, credentialFetch, defineExtension, defineTool } from "@promi/runtime/plugins";
import { schema } from "@promi/runtime/native";

export default host => defineExtension({
  name: "plugin.example-lookup",
  tools: [defineTool({
    name: "example_lookup",
    description: "Look a word up in the Example Dictionary.",
    parameters: schema.obj({ word: schema.str({ minLength: 1, maxLength: 100 }) }),
    replay: "safe",
    async execute(input, api, context) {
      try {
        const response = await credentialFetch(host, api, `https://api.example.com/v1/words/${encodeURIComponent(input.word)}`, undefined, context);
        if (!response.ok) return { output: [{ type: "text", text: `Lookup failed (${response.status}).` }], isError: true };
        return { output: [{ type: "text", text: await response.text() }] };
      } catch (error) {
        if (error instanceof CredentialUnavailableError)
          return { output: [{ type: "text", text: `Ask to approve an Example API key first (${error.status}).` }], isError: true };
        throw error;
      }
    },
  })],
});
```

**`credentialFetch(host, api, input, init, context)`** works like `fetch`:

- Any `https://` address on a host the plugin declared **and** the key allows: any path and query.
- Any method, headers and body: text, JSON, bytes, `FormData`, or a stream with `duplex: "half"`.
- Returns a normal `Response`; read it as text, JSON, bytes or a stream.
- The key goes where `credentialAuth` says. Don't set that header or query parameter yourself.
- Throws `CredentialUnavailableError` (with `status`) when there's no usable key. Nothing is sent.
- Throws an error naming the host when the address isn't allowed.

**`credentialStatus(host, api, context)`** checks without using the key or contacting anyone:

| Status | Meaning |
| --- | --- |
| `ready` | A key is chosen, approved for this plugin, and allowed on every host it needs. |
| `not-configured` | No key is chosen. |
| `locked` | The Vault is locked. |
| `approval-required` | A key is named but not approved for this plugin version or destination. Offer `settings` → `authorize_plugin` again. |
| `missing-hosts` | The chosen key isn't allowed on all the hosts the plugin needs. Offer `settings` → `authorize_plugin` to review missing hosts. |
| `unavailable` | The plugin has no `apiKey` key setting or is off. |

## What Promi enforces

- The key never reaches plugin code, tool results, logs or the model.
- Requests go only to `https://` hosts on both lists (the plugin's and the key's), on the default
  port, without user names. Redirects are followed only to allowed hosts; others come back as the
  redirect response, with no key sent.
- The plugin can't set the key's header or query parameter, `Host`, `Cookie`, `Range`,
  `Accept-Encoding` or other transport headers.
- Responses are checked as they stream. If one contains the key (plain, URL-encoded, form-encoded,
  base64 or base64url at any offset, hex or JSON-escaped), Promi stops it with an error before the key's last bytes reach the
  plugin. Headers that contain it are dropped. Network errors come back without details.
- Requests never open a dialog. The person approves the key separately; unattended runs work the same.
- Turning the plugin off, changing its settings or code, locking the Vault, editing or revoking the
  key stops any request in flight. Removing a host takes effect on the next request.

This isn't a sandbox. Plugins run inside Promi's own process with its permissions, so these rules
keep the key away from well-behaved plugin code and from the model; they can't stop deliberately
malicious plugin code, which could tamper with shared JavaScript built-ins to catch the key. Only
install plugins you trust. The rules also don't stop a plugin misusing the service itself, or an
allowed service storing the key somewhere the plugin can read it later.

## Boundaries

- A key with no hosts can't be used by any plugin until the person adds hosts in the Vault or
  plugin Settings. Hosts must be names, not IP addresses. Hosts are on the key, so allowing one
  for a plugin also allows it for other plugins that use the same key and need it.
- Plugins with their own built-in key handling (voice) don't use `credentialFetch`.
- Model providers use their own key handling ([Vault](promi://features/vault.md)); don't route model calls through this.
- Never ask the person to paste a key into chat or a plain text setting, and never pass a
  `{{reference}}` as if it were the key.
