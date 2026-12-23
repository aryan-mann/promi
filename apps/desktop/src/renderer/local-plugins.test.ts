import { describe, expect, it } from "vitest";

import { localPluginControls, pendingLocalPluginRow } from "./local-plugins.js";

const one = { id: "aaaaaaaa11111111", preparedAt: "2026-01-01T00:00:00.000Z", source: "/w/task-board", version: "1.0.0" };
const two = { id: "bbbbbbbb22222222", preparedAt: "2026-01-02T00:00:00.000Z", source: "/w/task-board" };

describe("local plugin controls", () => {
  it("offers removal and rollback as icon actions, naming copies by version only", () => {
    expect(localPluginControls({ plugin: "task-board", enabled: true, current: two, previous: one })).toEqual({
      actions: [
        { action: "remove", label: "Remove task-board (you can restore it)" },
        { action: "rollback", label: "Roll back to v1.0.0" },
      ],
    });
    expect(localPluginControls({ plugin: "task-board", enabled: true, current: one }))
      .toEqual({ version: "v1.0.0", actions: [{ action: "remove", label: "Remove task-board (you can restore it)" }] });
  });

  it("offers activating a waiting update, but not as a separate action for the first copy", () => {
    const controls = localPluginControls({ plugin: "task-board", enabled: true, current: one, pending: { ...two, version: "2.0.0" } });
    expect(controls.actions[0]).toEqual({ action: "activate", label: "Activate v2.0.0", text: "Activate v2.0.0" });
    expect(controls.waiting).toMatch(/^v2\.0\.0 is waiting to be activated \(checked /);
    const firstCopy = { plugin: "task-board", enabled: false, pending: one };
    expect(localPluginControls(firstCopy)).toEqual({ version: "v1.0.0", actions: [] });
    expect(pendingLocalPluginRow(firstCopy, "Built by you"))
      .toMatchObject({ id: "task-board", enabled: false, canDisable: true, installed: false });
    expect(pendingLocalPluginRow({ ...firstCopy, current: two }, "Built by you")).toBeUndefined();
  });

  it("offers restoring a removed plugin", () => {
    expect(localPluginControls({ plugin: "task-board", enabled: false, current: one, previous: two }))
      .toEqual({ version: "v1.0.0", status: "Removed", actions: [{ action: "restore", label: "Restore v1.0.0" }] });
  });
});
