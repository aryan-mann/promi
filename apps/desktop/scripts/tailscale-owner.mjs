// Both values come from the local Tailscale daemon, never from request headers.
// Tailscale's status Self.UserID and whois UserProfile.ID identify the owning account.
function userId(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function localTailscaleOwnerId(status) {
  return userId(status?.Self?.UserID);
}

export function isOwnedTailscalePeer(ownerId, whois) {
  const peerId = userId(whois?.UserProfile?.ID);
  return ownerId !== undefined && peerId !== undefined && ownerId === peerId;
}
