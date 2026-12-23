import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";
import { registerRefreshDraftSaver } from "../refresh-drafts.js";
import { SessionDraftStore } from "../session-memory-cache.js";

export const MAX_PICKS = 12;
export const MAX_EXCERPT = 4000;
export const MAX_COMMENT = 2000;
export const excerptSchema = z.object({
  location: z.string().min(1).max(512),
  text: z.string().max(MAX_EXCERPT),
});
const pickSchema = excerptSchema.extend({
  id: z.string().min(1), source: z.string().min(1).max(4096), comment: z.string().max(MAX_COMMENT),
});
export type Excerpt = z.infer<typeof excerptSchema>;
export type DraftPick = z.infer<typeof pickSchema>;

const empty: readonly DraftPick[] = [];
const drafts = new SessionDraftStore<readonly DraftPick[]>({
  key: "promi-composer-picks", parse: value => z.array(pickSchema).max(MAX_PICKS).parse(value),
});
registerRefreshDraftSaver(() => drafts.saveForRefresh());

export function usePicks(sessionId: string | undefined) {
  return useSyncExternalStore(
    useCallback(listener => sessionId ? drafts.subscribe(sessionId, listener) : () => {}, [sessionId]),
    () => sessionId ? drafts.get(sessionId) ?? empty : empty,
    () => empty,
  );
}

export function matchingPick(sessionId: string, source: string, excerpt: Excerpt | undefined) {
  return drafts.get(sessionId)?.find(pick => pick.source === source && pick.location === excerpt?.location && pick.text === excerpt.text);
}

export function savePick(sessionId: string, pick: DraftPick, editing: boolean): boolean {
  const current = drafts.get(sessionId) ?? empty;
  const index = current.findIndex(item => item.id === pick.id);
  if (editing && index < 0) return false;
  if (index < 0 && current.length >= MAX_PICKS) return false;
  drafts.set(sessionId, index < 0 ? [...current, pick] : current.map(item => item.id === pick.id ? pick : item));
  return true;
}

export function restorePick(sessionId: string, pick: DraftPick, index: number): boolean {
  const current = drafts.get(sessionId) ?? empty;
  if (current.length >= MAX_PICKS || current.some(item => item.id === pick.id)) return false;
  drafts.set(sessionId, [...current.slice(0, index), pick, ...current.slice(index)]);
  return true;
}

/** Keep anything added or edited while an earlier send was in flight. */
export function removePicks(sessionId: string, removed: readonly DraftPick[]) {
  const current = drafts.get(sessionId);
  if (!current || !removed.length) return;
  const rest = current.filter(pick => !removed.includes(pick));
  if (rest.length) drafts.set(sessionId, rest);
  else drafts.delete(sessionId);
}

/** Quote excerpts as data, not markup, slash commands, or a reply form. */
export function formatPicks(picks: readonly DraftPick[]) {
  return picks.map(({ source, location, text, comment }, index) => {
    const label = `Pick ${index + 1} · ${source} · ${location}`.replace(/[\r\n]/g, " ");
    const body = text ? `${label}\n${text}` : label;
    // Even an excerpt containing a fence, image or native UI must remain literal text.
    const fence = "`".repeat(Math.max(2, ...(body.match(/`+/g) ?? []).map(run => run.length)) + 1);
    return [fence + "text", body, fence, comment && `Comment: ${comment}`].filter(Boolean).join("\n");
  }).join("\n\n");
}
