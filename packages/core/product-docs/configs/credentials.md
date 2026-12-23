# Credentials

For encrypted named keys, private entry and `{{key.path}}` selection in supported fields, see
[Credentials Vault](promi://features/vault.md). Use the separate Vault selector in supported
model-provider settings. Review the displayed source and exact
destinations. Existing authentication is preserved until an explicit mode choice, not migrated.
Do not paste references into ordinary text, legacy API-key inputs or model-facing MCP arguments;
those do not expand them. Unsupported providers/transports and OAuth do not gain Vault access.

Vault entries include optional descriptions and compatibility tags; matches are not permission.
Plugins can use the [generic private credential API](promi://plugins/credentials.md) to check/request
a selection and make a destination-bound request without receiving the key. Selected locked,
missing or revoked keys never fall back to old credentials. Environment-based Bash routes below
remain a separate mechanism.

## Environment-based Bash credential routes

`core.credential_routes` maps an ordered list of host environment variables to one exact HTTPS host, an optional path-segment prefix, and a supported header injection method. The first non-empty source in `sourceEnvs` is used, which supports fallback names such as `EXAMPLE_API_KEY` then `FALLBACK_API_KEY`.

Routes start empty. Create only the exact destination grants the user authorizes, for example `api.example.test` with `/v1/` and Bearer injection. Upgrading existing routes preserves the user's grants; it never adds service destinations. Saved routes remain user-owned, including disabled routes and custom hosts.

Routes may also list credential-like environment names in `exposeAs`. Sandboxed commands see masked sentinel values under those names, allowing SDKs that require an environment variable to initialize, while the trusted TLS proxy substitutes the real credential only for the route's exact host. Multiple routes may expose the same alias to additional hosts only when they resolve to the same credential. Because masked substitution is host-scoped, `exposeAs` cannot be combined with a path-scoped route.

Routes store and return policy metadata only. They never store, display, log, or return the credential value, and credential values never reach the renderer. Trusted host code resolves an enabled route's first available source and injects it only after matching the exact TLS destination and normalized request path. Redirect destinations are matched again.

Supported injection forms are Bearer authorization, Basic authorization with a configured non-secret username, and a validated named header. Plain HTTP, wildcard hosts, encoded traversal, and path-prefix lookalikes do not match.

Credential routing protects credentials while the Bash sandbox is on. With sandbox protection off, Bash inherits the host's complete environment unchanged, including credentials; routing is not a secrecy boundary for that unprotected mode.

Before changing routes, use `settings` with `kind: "describe"` for `core.credential_routes`; use its live operation schema and revision. A model-requested route change requires human confirmation and refreshes protected credentials for future Bash work.
