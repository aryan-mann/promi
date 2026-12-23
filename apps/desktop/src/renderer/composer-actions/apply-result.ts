import type { ComposerAction, ComposerDraft } from "@promi/protocol";

/**
 * Put text at the selection (replacing it, if any), with single spaces where it meets other words.
 * Returns the new draft and where the caret goes, just after the inserted text.
 */
export function insertText(
  draft: string,
  selection: { start: number; end: number },
  inserted: string,
): { text: string; caret: number } {
  const start = Math.max(0, Math.min(selection.start, draft.length));
  const end = Math.max(start, Math.min(selection.end, draft.length));
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const words = inserted.trim();
  if (!words) return { text: draft, caret: end };
  const lead = before.length > 0 && !/\s$/u.test(before) ? " " : "";
  const trail = after.length > 0 && !/^[\s.,;:!?)\]}]/u.test(after) ? " " : "";
  const added = `${lead}${words}${trail}`;
  return { text: `${before}${added}${after}`, caret: before.length + lead.length + words.length };
}

/** What a `replace` result replaces: the selection, or the whole draft when nothing is selected. */
export function replaceRange(draft: ComposerDraft): { start: number; end: number } {
  return draft.selectionStart < draft.selectionEnd
    ? { start: draft.selectionStart, end: draft.selectionEnd }
    : { start: 0, end: draft.text.length };
}

/** Replace the selection, or the whole draft when nothing is selected; the caret ends after it. */
export function replaceText(draft: ComposerDraft, replacement: string): { text: string; caret: number } {
  const { start, end } = replaceRange(draft);
  const text = `${draft.text.slice(0, start)}${replacement}${draft.text.slice(end)}`;
  return { text, caret: start + replacement.length };
}

/** A `selection` action's input: the selected text, or the whole draft when nothing is selected. */
export function selectionInput(draft: ComposerDraft): string {
  const { start, end } = replaceRange(draft);
  return draft.text.slice(start, end);
}

/**
 * The actions that get a composer button. Audio actions don't: they are the transcriber behind the
 * voice mode button, which is the composer's one way to speak.
 */
export function composerButtonActions<T extends Pick<ComposerAction, "input">>(actions: readonly T[]): T[] {
  return actions.filter((action) => action.input !== "audio");
}

/**
 * Which actions get their own button and which go in the overflow menu. A phone fits two buttons
 * beside send, a wider composer three; past that the last slot becomes a "More" menu.
 */
export function splitComposerActions<T extends Pick<ComposerAction, "plugin" | "id">>(
  actions: readonly T[],
  mobile: boolean,
): { inline: T[]; overflow: T[] } {
  const slots = mobile ? 2 : 3;
  if (actions.length <= slots) return { inline: [...actions], overflow: [] };
  return { inline: actions.slice(0, slots - 1), overflow: actions.slice(slots - 1) };
}

/** Stable identity of one action across reloads of the list. */
export function composerActionKey(action: Pick<ComposerAction, "plugin" | "id">): string {
  return `${action.plugin}/${action.id}`;
}
