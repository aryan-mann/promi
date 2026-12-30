import { designLocationSchema, formatDesignComments, MAX_SESSION_MESSAGE_CHARS, type DesignCommentsResult, type DesignPick, type SentPick } from "@promi/protocol";

// Previously attached individual elements can still be revealed from Picks.
export function readDesignPick(pick: SentPick): DesignPick | undefined {
  try {
    const target = designLocationSchema.safeParse(JSON.parse(pick.location));
    if (target.success) return { ...target.data, text: pick.text, comment: pick.comment };
  } catch { /* Other pickers use plain-text locations. */ }
}

/** Send exactly what the count represents. Never split one gesture into multiple turns. */
export function designBatch(path: string, result: DesignCommentsResult) {
  const open = new Map(result.threads.filter(t => !t.resolved).map(t => [t.id, t.messages]));
  const ids = [...open.keys()].sort();
  const count = ids.length;
  const message = count ? formatDesignComments(path, result.commentsFile, ids) : undefined;
  // A new reply makes a previously sent set actionable again. Draft changes
  // and the 2.5s poll alone must not re-enable a just-sent button.
  const version = ids.map(id => {
    const messages = open.get(id)!;
    return `${id}:${messages.length}:${messages.at(-1)?.createdAt}`;
  }).join(",");
  if (count && (!message || message.length > MAX_SESSION_MESSAGE_CHARS)) {
    return { count, version, error: message ? "Too many comments for one message. Resolve some first." : "Can’t attach this design reference." };
  }
  return { count, version, message };
}
