# Tailscale Serve sharing

Local repository production browser hosts can expose the same supervised application through an additional loopback ingress and Tailscale Serve HTTPS. Settings → App → Remote access is host-owned: no agent runtime or second profile writer is created, and toggling sharing does not rebuild/restart the core.

## Packaged Mac app

Open **Promi → Remote Access…** or **Settings → This app → Remote access**. Sign in to Tailscale on both devices using the same account. Choose an unused HTTPS port (default 1337), turn on the switch, set a separate password of at least 12 characters and confirm. Copy the displayed HTTPS address and open it on the other device. This gives access to the same workspace, including agent tools. Keep the Mac awake.

The unlocked local Electron window manages the route. A separate listener proxies to the running core. The password verifier and sessions stay in memory. Enabling **Run in Background** keeps access available after the last window closes. Turning sharing off or quitting completely revokes access and attempts to remove the exact route. A crash can leave a stale Serve mapping. Check Serve status if cleanup fails. The next launch attempts cleanup using the private desktop-serve receipt and never restores access automatically.

## Browser adoption and scope

This host change needs a separately approved manual launcher adoption plus a captured renderer Rebuild. Do not restart the current control conversation to apply it. Start the adopted source production host locally with `pnpm start`; the existing `start:tailscale` direct-certificate mode remains unchanged and cannot manage this Serve configuration. Development and standalone CLI distributions report unsupported rather than pretend to manage sharing.

The direct-certificate launcher no longer removes a presumed legacy Serve route during startup; foreign mappings must be inspected by their owner rather than deleted to free a port.

The browser launcher manages one root HTTPS Serve route on port 443. The Mac app uses the selected port. It requires an existing running, user-owned Tailscale node and HTTPS certificate domain setup. It never signs in, enables global tailnet HTTPS policy, configures Funnel, resets Serve or changes tailnet grants. Occupied or changed routes fail with a conflict; only an exactly owned route may be removed. Another actor’s configuration is not Promi’s to repair. Route changes are rechecked, but the Tailscale CLI does not provide Promi with a cross-application configuration lock; concurrent external administration requires review.

## Authentication and transport

The dedicated Serve ingress binds only to loopback. Every request (including login/assets/recovery) must match the explicitly allowed `Tailscale-User-Login`; missing/tagged/other identities fail closed. Allowed login defaults to the verified local owner, never the first incoming HTTP request. In this owner-only implementation an explicit email must match that verified node owner; it is not an invitation/other-user allowance. A missing optional Self.Tags field is valid for untagged nodes in Tailscale’s JSON format; nonempty tags and missing owner identity are rejected. Promi password authentication remains independently mandatory. Requests to the normal local listener never gain identity authority from these headers.

Serve strips client-supplied identity headers and supplies the authenticated peer identity. A different loopback port is not cryptographic authentication of the proxy: another same-OS-account process can forge headers, as it already has host-account authority. Do not claim this isolates hostile local processes. Never accept `X-Forwarded-Proto` globally. Only the dedicated owner-gated Serve listener supplies its exact configured external HTTPS origin to private-entry/computer transport guards. Those guards still validate Host, Origin, JSON and Fetch Metadata before core proxy rewriting. Secure cookies and WebSocket origin/generation/login checks use that external origin.

The Settings management endpoint `/__promi/sharing` is local-only, password authenticated, same-origin JSON and generation/revision checked. Its fixed input contains only desired enabled state and allowed login, never commands, paths, arbitrary ports or environment values. Renderer confirmation describes the network effect before submission. Remote clients can read an unsupported explanation but cannot change local sharing policy.

## Browser persistence and revocation

Private host configuration lives beneath the selected profile’s `tailscale-serve/`, outside model-visible `state/`, application generations and source. Desired state, actual observed state and owned-route receipt are distinct. Invalid private files must not be overwritten as guessed defaults. Failure of optional sharing setup leaves the local host/recovery available. The runtime manifest still describes the primary local origin; use sharing status, not that primary exposure field alone, to inspect the additional Serve entry.

Disabling persists the denial and revokes remote sockets before CLI cleanup. Email changes also revoke open remote connections. Accepted core work is not cancelled or replayed. Failed cleanup is shown as an error, not a false claim that the route was removed. While the host is alive, a failed cleanup retains a deny-all listener to reserve the old port; freeing it could direct stale forwarding to an unrelated process. A disabled saved receipt re-reserves that port at startup without changing the daemon, or reports a port conflict. While the host is fully stopped no process can reserve its port: do not claim stale Serve configuration is harmless or removed then; the route still needs explicit cleanup. Host shutdown closes its ingress but does not erase the user’s desired sharing preference or delete unrelated Tailscale configuration.

## Verification

Use deterministic fake CLI responses and real scratch HTTP/WebSocket transport, not the real Tailscale daemon, for normal tests. Cover owner/header/login gates, secure-cookie/origin handling, missing/tagged identity, failed cleanup, malformed config, revision races, occupied/changed/Funnel routes, remote revocation and local continuity. Run repository typecheck/tests. Real Tailscale route changes, second-device access and native daemon permissions need separate explicit approval; fake command success is not platform acceptance.
