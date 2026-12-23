/**
 * A short-lived mobile Ask Promi field kept its own unsent text under this key. That field is gone,
 * so the text is offered back once, explicitly, and only ever added to the Main Chat composer —
 * never sent, and never written over the draft already there.
 */
const legacyKey = (mainChatId: string) => `promi-global-main-draft:${encodeURIComponent(mainChatId)}`;

export function readLegacyMainDraft(mainChatId: string | undefined): string | undefined {
  if (!mainChatId) return undefined;
  try {
    const text = localStorage.getItem(legacyKey(mainChatId)) ?? "";
    return text.trim() ? text : undefined;
  } catch {
    return undefined;
  }
}

export function clearLegacyMainDraft(mainChatId: string | undefined): void {
  if (!mainChatId) return;
  try {
    localStorage.removeItem(legacyKey(mainChatId));
  } catch {
    // Leaving it costs nothing: the offer simply appears again next time.
  }
}
