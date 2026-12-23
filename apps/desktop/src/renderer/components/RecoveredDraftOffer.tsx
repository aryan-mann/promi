import { useCallback, useEffect, useRef, useState } from "react";

import { clearLegacyMainDraft, readLegacyMainDraft } from "../legacy-main-draft.js";
import { Button } from "./ui/button.js";

/**
 * Offers unsent text from the retired mobile Ask Promi field back to whichever Main Chat composer is
 * on screen. Accepting only appends it to that composer's draft; nothing is ever sent or replaced.
 * The old copy is forgotten once the composer has actually taken the text, or on Discard.
 */
export function useRecoveredDraftOffer(mainChatId: string | undefined) {
  const [text, setText] = useState(() => readLegacyMainDraft(mainChatId));
  const pendingId = useRef<number>(undefined);
  useEffect(() => { setText(readLegacyMainDraft(mainChatId)); }, [mainChatId]);

  /** The current text if it is still waiting (another surface may have taken it already). */
  const take = useCallback((draftId: number): string | undefined => {
    const current = readLegacyMainDraft(mainChatId);
    if (!current) { setText(undefined); return undefined; }
    pendingId.current = draftId;
    return current;
  }, [mainChatId]);
  const applied = useCallback((draftId: number) => {
    if (pendingId.current !== draftId) return;
    pendingId.current = undefined;
    clearLegacyMainDraft(mainChatId);
    setText(undefined);
  }, [mainChatId]);
  const discard = useCallback(() => {
    clearLegacyMainDraft(mainChatId);
    setText(undefined);
  }, [mainChatId]);

  return { text, take, applied, discard };
}

export function RecoveredDraftBanner({ text, disabled, onAdd, onDiscard }: {
  text: string;
  disabled: boolean;
  onAdd(): void;
  onDiscard(): void;
}) {
  return <div className="banner recovered-draft" data-semantic-id="recovered-draft" role="status">
    <span className="recovered-draft-copy">
      <strong>You have an unsent message from earlier</strong>
      <span className="recovered-draft-preview">{text.trim().replace(/\s+/g, " ")}</span>
    </span>
    <span className="recovered-draft-actions">
      <Button type="button" variant="ghost" size="sm" onClick={onDiscard}>Discard</Button>
      <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={onAdd}>Add to message</Button>
    </span>
  </div>;
}
