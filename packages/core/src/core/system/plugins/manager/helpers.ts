import { parseVaultReference, type PluginConfigurationProperty } from "@promi/protocol";
import type { Candidate } from "./types.js";

/** Deliberately excludes every resource that can change a running conversation. */
export function isBrowserOnly(c: Candidate): boolean {
  const p = c.plugin;
  return !!(p.stylesheet || p.contributions.length) && !c.problem && !c.declaration && !c.piPackage && !p.definition.package
    && !p.definition.tools && !p.definition.configuration && !p.hasMcpServers && p.dataVersion === undefined
    && !p.skillPaths.length && !p.messageComponents.length
    && p.contributions.every(page => !page.permissions.capabilities.some(cap => cap === "tools.call" || cap === "channels")
      && (page.kind !== "threadPanel" || !page.tools.length))
    && !p.composerActions.length && !p.speechOutputs.length && !p.computerProviders?.length;
}

/** Injective UTF-8 encoding also obeys native section-key syntax (dots are forbidden). */
export function pluginSectionPrefix(id: string): string { return `plugin_${Buffer.from(id, "utf8").toString("hex")}_`; }

export function validateSetting(p: PluginConfigurationProperty, value: unknown): string | number | boolean {
  if (p.type === "boolean") { if (typeof value !== "boolean") throw new Error("Expected boolean"); return value; }
  if (p.type === "string") {
    if (typeof value !== "string" || (p.enum && !p.enum.includes(value)) || (p.minLength !== undefined && value.length < p.minLength) || (p.maxLength !== undefined && value.length > p.maxLength) || (p.format === "secret-ref" && value !== "" && !parseVaultReference(value))) throw new Error("Invalid string setting");
    return value;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || (p.type === "integer" && !Number.isInteger(value)) || (p.minimum !== undefined && value < p.minimum) || (p.maximum !== undefined && value > p.maximum) || (p.multipleOf !== undefined && !Number.isInteger(value / p.multipleOf))) throw new Error("Invalid numeric setting");
  return value;
}
