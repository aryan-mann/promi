# Access from your other devices

A supported local browser host can share the same running Promi through **Tailscale Serve**. Local access remains available, and changing sharing does not restart ongoing work. This is private Tailnet access, not public access through Funnel.

Open **Settings → App → Remote access** from the server’s local address. Review the change before applying it. Tailscale must already be connected and set up for HTTPS. Promi does not sign in to Tailscale, invite users, change your tailnet’s access rules or overwrite unrelated sharing configuration.

Only the configured Tailscale account can reach Promi’s login; missing or different identities are blocked. The allowed email defaults to the verified server owner. **Promi login is still required.** This is not a multi-user workspace or protection against someone controlling the server’s OS account.

Turning sharing off disconnects remote clients but leaves local access and already accepted work running. If cleanup fails, Promi explains that remote access is blocked in the app but Tailscale configuration still needs attention. Check status rather than automatically retrying an uncertain change.

Some launch modes do not support these controls. Follow their displayed explanation; do not restart the instance hosting your conversation or change services/network settings without approval. Applying source changes is separate from activating the updated host.
