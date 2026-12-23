import { mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { NativeFileModelPreferences } from "../src/core/models/preferences.js";
import * as settingsFile from "../src/core/config/settings-file.js";

it("reuses parsed defaults across reads and invalidates on explicit reload, writes and external replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-model-preferences-"));
  const path = join(root, "settings.json");
  const read = vi.spyOn(settingsFile, "readSettingsJson");
  try {
    const prefs = new NativeFileModelPreferences(path);
    expect(prefs.read()).toEqual({});
    expect(prefs.read()).toEqual({});
    expect(read).toHaveBeenCalledTimes(1);
    await writeFile(path, JSON.stringify({ defaultProvider: "one", defaultModel: "abc" }), { mode: 0o600 });
    const result = prefs.read();
    expect(result).toEqual({ provider: "one", modelId: "abc" });
    result.modelId = "caller-owned";
    expect(prefs.read().modelId).toBe("abc");
    expect(read).toHaveBeenCalledTimes(2);
    prefs.reload();
    expect(prefs.read().modelId).toBe("abc");
    expect(read).toHaveBeenCalledTimes(3);

    await writeFile(path, JSON.stringify({ defaultProvider: "one", defaultModel: "def" }));
    await utimes(path, 1, 1); // Distinguish same-size writes even on a coarse filesystem clock.
    expect(prefs.read().modelId).toBe("def");
    const replacement = join(root, "replacement.json");
    await writeFile(replacement, JSON.stringify({ defaultProvider: "two", defaultModel: "ghi" }), { mode: 0o600 });
    await rename(replacement, path);
    expect(prefs.read()).toEqual({ provider: "two", modelId: "ghi" });
    prefs.save({ provider: "two", modelId: "jkl", thinkingLevel: "low" });
    expect(prefs.read()).toEqual({ provider: "two", modelId: "jkl", thinkingLevel: "low" });
    await writeFile(path, "{broken");
    expect(() => prefs.read()).toThrow("Repair");
  } finally { read.mockRestore(); await rm(root, { recursive: true, force: true }); }
});
