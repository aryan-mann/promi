import type { JsonValue } from "@promi/runtime/native";
import { legacyCustomAttribution } from "./offline-legacy-custom.js";

/** DATA only. No notify extension, old runtime, task or execution dependency. */
export function promiBrowserCustomAttribution(data: JsonValue | undefined) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid browser custom DATA");
  if (typeof data.customType !== "string" || typeof data.display !== "boolean") throw new Error("Invalid browser custom envelope");
  const provenance = data.browserData;
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)
    || provenance.codec !== "promi-browser-data-v1" || !Object.hasOwn(provenance, "originalDisplay")
    || provenance.normalizedDisplay !== Boolean(provenance.originalDisplay)
    || data.display !== provenance.normalizedDisplay) throw new Error("Invalid browser custom provenance");
  const projection = data.display && data.customType === "promi.notification" ? "notification" : "hidden";
  if (provenance.projection !== projection) throw new Error("Browser custom projection conflict");
  // Invalid notification details are refused even when historical display is falsy.
  // Deliberately do not copy the old renderer's permissive malformed-details drops.
  const details = data.customType === "promi.notification"
    ? legacyCustomAttribution({ ...data, display: true }) : undefined;
  return projection === "hidden" ? "hidden" as const : details!;
}

/** Existing strict DATA remains strict. Only importer-recorded provenance selects
 * historical browser semantics; legacySource is never globally reinterpreted. */
export function historicalCustomAttribution(data: JsonValue | undefined) {
  if (data && typeof data === "object" && !Array.isArray(data) && Object.hasOwn(data, "browserData")) return promiBrowserCustomAttribution(data);
  return legacyCustomAttribution(data);
}
