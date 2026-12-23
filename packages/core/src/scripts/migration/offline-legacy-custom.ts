import type { JsonValue } from "@promi/runtime/native";
import type { LegacyEntry } from "@promi/runtime/history";
import { sessionHistoryItemSchema } from "@promi/protocol";

/** DATA validation only. Never imports notify.ts / the old extension runtime. */
export function legacyCustomAttribution(data: JsonValue | undefined) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid legacy custom envelope");
  if (data.display === false) return "hidden" as const;
  if (data.customType !== "promi.notification" || !data.details || typeof data.details !== "object" || Array.isArray(data.details)) throw new Error("Unsupported visible legacy custom entry");
  const item = sessionHistoryItemSchema.parse({ ...data.details, id: "legacy-validation", timestamp: 0, role: "notification" });
  if (item.role !== "notification") throw new Error("Invalid historical attribution");
  const { id: _id, timestamp: _time, role: _role, ...details } = item;
  return details;
}

/** Aggregate bounded nonsecret reasons, not parser errors containing historical DATA. */
export function assertSupportedLegacyCustom(entries: readonly LegacyEntry[], codec?: "promi-browser-data-v1"): void {
  if (codec !== undefined && codec !== "promi-browser-data-v1") throw new Error("Unknown legacy DATA codec");
  const customIds = new Set<string>();
  let visibleUnsupported = 0, customEdits = 0, bash = 0, uncertain = 0;
  for (const entry of entries) {
    const custom = entry.type === "custom_message" ? entry : entry.type === "message" && entry.message.role === "custom" ? entry.message : undefined;
    if (custom) {
      customIds.add(entry.id);
      try {
        if (codec) {
          // Prior browser hides ALL unknown types, including truthy ones. Notification
          // details still validate; no broader malformed-DATA forgiveness.
          if (custom.customType === "promi.notification") legacyCustomAttribution({ customType: custom.customType, display: true, ...(custom.details === undefined ? {} : { details: custom.details }) });
        } else legacyCustomAttribution({ customType: custom.customType, display: custom.display, ...(custom.details === undefined ? {} : { details: custom.details }) });
      }
      catch { visibleUnsupported++; }
    }
    if (entry.type === "message" && entry.message.role === "bashExecution") bash++;
    if (entry.type === "message" && entry.message.role === "assistant" && ["pending", "deferred"].includes(entry.message.stopReason)) uncertain++;
  }
  for (const entry of entries) if (entry.type === "context_edit" && customIds.has(entry.targetId)) customEdits++;
  // Bash lacks an honest product transcript representation. Pending/deferred model
  // receipts must remain archived for human review, not become a resumable generation.
  if (visibleUnsupported || customEdits || bash || uncertain) throw new Error(`Unsupported history: visible-custom=${visibleUnsupported}; custom-context-edits=${customEdits}; bash=${bash}; uncertain-assistants=${uncertain}`);
}
