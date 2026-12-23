import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { modelThinkingLevelSchema } from "@promi/protocol";
import type { NativeModelPreferences } from "./settings.js";
import { readSettingsJson, writeSettingsFileDurably } from "../config/settings-file.js";

/** SDK-free ownership of model defaults and this profile's OAuth installation ID.
 * Pass paths.settingsFile from the host; directory creation/profile lock belongs to parent.
 * Reads fresh before each synchronous write to preserve plugin-owned settings.
 */
export class NativeFileModelPreferences implements NativeModelPreferences {
  private cached?: { stamp: string; value: ReturnType<NativeModelPreferences["read"]> };

  constructor(private readonly path: string) {}

  private stamp(): string | undefined {
    try {
      const stat = lstatSync(this.path, { bigint: true, throwIfNoEntry: false });
      return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":") : "missing";
    } catch { return undefined; } // Let the validated reader report any access failure.
  }

  reload(): void { this.cached = undefined; }

  private document(): Record<string, unknown> {
    const result = readSettingsJson(this.path);
    if (result.kind === "missing") return {};
    if (result.kind !== "parsed" || result.value === null || typeof result.value !== "object" || Array.isArray(result.value)) {
      throw new Error("Model preferences could not be read. Repair the settings file before saving.");
    }
    return Object.fromEntries(Object.entries(result.value));
  }
  /** Created only when a person starts a login that requires an installation ID. */
  getDeviceId(): string {
    const document = this.document();
    if (document.deviceId !== undefined) {
      if (typeof document.deviceId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(document.deviceId)) {
        throw new Error("The saved installation ID is invalid. Review model settings before signing in.");
      }
      return document.deviceId;
    }
    const deviceId = randomUUID();
    document.deviceId = deviceId;
    this.write(document);
    return deviceId;
  }
  read(): ReturnType<NativeModelPreferences["read"]> {
    const stamp = this.stamp();
    if (this.cached && this.cached.stamp === stamp) return { ...this.cached.value };
    const document = this.document();
    const level = modelThinkingLevelSchema.safeParse(document.defaultThinkingLevel);
    const value = {
      ...(typeof document.defaultProvider === "string" ? { provider: document.defaultProvider } : {}),
      ...(typeof document.defaultModel === "string" ? { modelId: document.defaultModel } : {}),
      ...(level.success ? { thinkingLevel: level.data } : {}),
    };
    // Never associate a parsed document with a different inode/revision if it
    // was edited or replaced while the validated read was in progress.
    this.cached = stamp !== undefined && stamp === this.stamp() ? { stamp, value } : undefined;
    return { ...value };
  }
  save(value: Parameters<NativeModelPreferences["save"]>[0]): void {
    if (!value.provider || !value.modelId) throw new Error("Choose a model before saving");
    const document = this.document();
    document.defaultProvider = value.provider; document.defaultModel = value.modelId;
    if (value.thinkingLevel !== undefined) document.defaultThinkingLevel = modelThinkingLevelSchema.parse(value.thinkingLevel);
    this.write(document);
  }
  private write(document: Record<string, unknown>): void {
    this.reload(); // A write may throw after rename; never retain the previous revision.
    writeSettingsFileDurably(this.path, JSON.stringify(document, null, 2) + "\n");
  }
}
