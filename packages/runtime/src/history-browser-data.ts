/** Operator-selected historical PROMI BROWSER DATA semantics, not a schema relaxation.
 * No legacy runtime dependency. Original bytes are read/archived by IndexedLegacy.
 */
import { z } from "zod";
import { record, type LegacyEntry } from "./history";

export const PROMI_BROWSER_DATA_CODEC = "promi-browser-data-v1" as const;
export type PromiBrowserDataCodec = typeof PROMI_BROWSER_DATA_CODEC;
export function legacyCodecKey(codec: PromiBrowserDataCodec | undefined): string {
  if (codec === undefined) return "strict-v3";
  if (codec !== PROMI_BROWSER_DATA_CODEC) throw new Error("Unknown legacy DATA codec");
  return codec;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function custom(value: unknown): Record<string, unknown> | undefined {
  if (!object(value)) return undefined;
  if (value.type === "custom_message") return value;
  if (value.type === "message" && object(value.message) && value.message.role === "custom") return value.message;
  return undefined;
}
/** Presence is required. Only a present JSON display is converted; every other field
 * still passes the exact strict record schema, including nested message envelopes.
 * Explicit null is JSON/falsy; absent/undefined is deliberately NOT repaired.
 */
export function parsePromiBrowserDataRecord(value: unknown): LegacyEntry {
  if (!object(value)) return record.parse(value);
  const message = custom(value);
  if (!message) return record.parse(value);
  if (!Object.hasOwn(message, "display")) throw new Error("Missing custom display is unsupported");
  const originalDisplay = z.json().parse(message.display);
  const normalized = { ...message, display: Boolean(originalDisplay) };
  const envelope = value;
  return record.parse(envelope.type === "custom_message" ? normalized : { ...envelope, message: normalized });
}
/** Called from the indexed owner's private immutable raw record, never from a
 * sanitized source. Both original display and projection are native DATA provenance.
 */
export function promiBrowserCustomData(value: unknown) {
  const entry = parsePromiBrowserDataRecord(value);
  const raw = custom(value);
  if (!raw) return undefined;
  const message = entry.type === "custom_message" ? entry : entry.type === "message" && entry.message.role === "custom" ? entry.message : undefined;
  if (!message) throw new Error("Custom DATA mismatch");
  const originalDisplay = z.json().parse(raw.display);
  return {
    customType: message.customType, display: message.display,
    ...(message.details === undefined ? {} : { details: message.details }),
    browserData: {
      codec: PROMI_BROWSER_DATA_CODEC, originalDisplay,
      normalizedDisplay: message.display,
      projection: message.display && message.customType === "promi.notification" ? "notification" : "hidden",
    },
  };
}
