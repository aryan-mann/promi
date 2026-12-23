import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { PluginDiagnosticJournal, pluginStage, tracePluginOperation } from "../src/core/system/plugins/operation-diagnostics.js";
import { PluginIdleWindowTimeout, waitForIdlePublication } from "../src/core/system/product-tools/platform-publication.js";

it("persists bounded records and exposes only allowlisted failure details after reopening", async () => {
  const root = mkdtempSync(join(tmpdir(), "promi-plugin-diagnostics-"));
  const path = join(root, "test.sqlite");
  let db = new DatabaseSync(path);
  try {
    PluginDiagnosticJournal.install(db);
    let journal = new PluginDiagnosticJournal(db);
    for (let i = 0; i < 270; i++) await tracePluginOperation(journal, { operation: "settings", plugin: "old" }, async () => {});
    await expect(tracePluginOperation(journal, { operation: "activate", plugin: "terminal-fixture", copy: "a".repeat(16) }, async () => {
      pluginStage("selection");
      await waitForIdlePublication(async () => [{ reason: "native-submissions-retained" }, { reason: "fixture must not leak" }], false, -1);
    })).rejects.toThrow(PluginIdleWindowTimeout);
    await expect(tracePluginOperation(journal, { operation: "activate", plugin: "terminal-fixture" }, async () => {
      pluginStage("plugin-load");
      throw Object.assign(new Error("fixture must not leak"), { code: "ENOSPC" });
    })).rejects.toThrow("fixture must not leak");
    db.close(); db = new DatabaseSync(path); journal = new PluginDiagnosticJournal(db);
    const rows = journal.recent({ plugin: "terminal-fixture" });
    expect(rows[0]).toMatchObject({ stage: "plugin-load", outcome: "failed", reason: "disk-full" });
    expect(rows.find(row => row.reason === "idle-window-expired")).toMatchObject({ stage: "idle-window", copy: "a".repeat(16), blockers: ["native-submissions", "other"] });
    expect(JSON.stringify(rows)).not.toContain("fixture must not leak");
    expect(journal.recent()).toHaveLength(48);
    expect(db.prepare("SELECT count(*) AS n FROM plugin_operation_diagnostics").get()?.n).toBe(256);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
