# Host boundaries

Use this guide when changing who can connect, approve work or touch private data.
Paths below are in the checkout, not the installed bundle.

## Accept a connection

- `packages/core/src/core/lifecycle/serve.ts` writes one readiness envelope to stdout.
  It carries private connection material. Only the owning supervisor consumes it; never
  log it, forward it to a browser console or use stdout for diagnostics. Send redacted
  diagnostics to stderr.
- Keep the core on loopback with bearer authentication. Check origin and authorization
  for HTTP and WebSocket upgrades, not just the entry page. See `transport/websocket-listener.ts`
  under `packages/core/src/core/` and `docs/app-contract.md`. Verify the expected server
  identity before using a reconnected client. Never replay an uncertain mutation.
- Browser login gates connection discovery and proxy access, even locally. Sandboxed
  commands can reach loopback. Preserve same-origin login, rate limits, opaque HttpOnly
  SameSite=Lax sessions, Secure on HTTPS, expiry and revocation. Keep passwords and
  rotation in private host flows; persist only the private salted verifier. Don't use
  password opt-out as a repair. Electron honors an existing verifier in main, not React.
  See `apps/desktop/scripts/password-auth.mjs`.
- Direct Tailnet HTTPS requires a Tailnet peer and a verified match between its
  `tailscale whois` account ID and the local node owner from `tailscale status`.
  Refuse unknown owners; no allowlist or environment bypass. ACLs are additional.
  Keep certificate keys private and remove temporary files before serving.
  [Tailscale Serve](promi://dev/tailscale-serve.md) is separate: preserve mandatory
  login and verified owner filtering. No Funnel, global reset, foreign route removal
  or automatic tailnet policy changes. Network changes need separate approval.

## Authorize an operation

Follow a tool from `packages/core/src/core/system/product-tools/` through its binding
to the owning service. Use the runtime's native schema API for tool parameters.
Resolve authority from host records, never model arguments, caller labels or UI state.

1. Enforce the same native permission checks for direct, discovered, nested and delegated
   calls. Under `packages/core/src/core/security/`, keep policy evaluation independent
   of Pi. The strictest active decision wins. Denials precede dialogs; an undecidable
   judge rule requires confirmation. Deny when nobody can answer. See `docs/security.md`.
2. Preserve required human confirmations, including model-requested settings and automation
   changes, trust grants, chat creation outside authorized scope and plugin activation.
   `state/interaction-broker.ts` carries a typed request and choice. The domain owner
   revalidates identity, scope and current state after the wait and performs the effect.
   Never take arbitrary tool results or executable actions from the renderer.
3. Keep approvals independent. Native code runs with host authority, not inside the Bash
   sandbox. Preserve source and content binding for [plugin activation](promi://dev/native-plugins.md);
   it grants no page, tool, send, filesystem or [credential](promi://dev/credential-vault.md)
   permission. A connection approval doesn't authorize every remote action. Keep secrets
   and OAuth callbacks in host-owned private flows; return status only.
4. Check canonical paths against current read/write grants, including symlinks and new-file
   parents. Preserve protected defaults and explicit user choices. Sandbox initialization
   failure must refuse execution. Disabling protection exposes the host environment;
   it never expands consent. [One-file approvals](promi://dev/filesystem-approvals.md)
   don't change trust. Keep credential injection destination-bound in the trusted worker;
   abort commands across credential-policy changes.

## Keep data and capabilities separate

Use `createAppPaths()`, never Pi's personal profile. Lock the resolved profile before
opening databases; don't repair or overwrite unreadable settings or trust files.
Retain protected defaults, blocked writes and explicit recovery. For authorized transcript
diagnosis inspect a private, consistent copy, never the live conversation database.
See [storage](promi://dev/transcripts.md), [model-visible state](promi://dev/model-visible-state.md)
and `docs/transcript-debug.md`. Never put approvals or secrets in shared state.
Local review discussions grant no repository access or permission to publish.

For desktop-only operations extend `ElectronCapabilityServer` and
`packages/core/src/features/desktop/electron.ts` with a narrow validated allowlist.
Keep its private bearer callback on `http://127.0.0.1`; no generic IPC, Electron imports
in core or Pi dependency in main. Bundle source-only workspace packages, not the
`electron` installer shim.
