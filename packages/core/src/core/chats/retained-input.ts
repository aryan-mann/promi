import * as P from "@promi/protocol";
import type { EntryRecord } from "@promi/runtime/native";
import { validateSessionImages } from "../filesystem/local-images.js";

/** Recover only the exact input representation that the public message contract can carry.
 * Native ImageContent stores bytes + MIME, not composer filenames, paths or thumbnails.
 * Refuse unknown metadata rather than silently discarding it or inventing replacements. */
export function retainedNativeInput(entry: EntryRecord | undefined): P.SessionMessage {
  const messages = entry?.model;
  const message = (entry?.kind === "pi.user" || entry?.kind === "promi.user-clock") && messages?.length === 1 && messages[0];
  if (!message || message.role !== "user") throw new Error("Choose a human-authored message in the current branch");
  let text = "";
  const images: P.SessionImage[] = [];
  if (typeof message.content === "string") text = message.content;
  else {
    let sawText = false;
    for (const block of message.content) {
      if (block.type === "text") {
        if (sawText || images.length || Object.keys(block).some(key => key !== "type" && key !== "text")) throw new Error("This source text layout or metadata cannot be restored exactly; no branch was changed");
        sawText = true; text = block.text;
      } else if (block.type === "image") {
        if (Object.keys(block).some(key => key !== "type" && key !== "data" && key !== "mimeType")) throw new Error("This source image has metadata the input contract cannot retain; no branch was changed");
        const parsed = P.sessionImageSchema.safeParse({ data: block.data, mimeType: block.mimeType });
        if (!parsed.success) throw new Error("This source image is unavailable, unsupported or exceeds attachment bounds; no branch was changed");
        images.push(parsed.data);
      } else throw new Error("This source content cannot be restored exactly; no branch was changed");
    }
  }
  const parsed = P.sessionMessageSchema.safeParse({ text, images });
  if (!parsed.success) throw new Error("This source input exceeds current message bounds; no branch was changed");
  try { validateSessionImages(parsed.data.images); }
  catch { throw new Error("This source image has invalid bytes, format or size; no branch was changed"); }
  return parsed.data;
}
