import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { databasePath } from "../../built-in-plugins/todo-board/com.promi/tools/data.ts";
import { todoBoardDatabasePath } from "../src/features/todo-board/host.js";

it("finds the Todo board database where the plugin keeps it", () => {
  expect(todoBoardDatabasePath("/profile/state")).toBe(databasePath("/profile/state"));
  expect(() => todoBoardDatabasePath("relative/state")).toThrow();
});


// Unit-test adapter only: the built-core workflow tests own discovery, loading and page transport.
it("runs the bundled Todo logic against only generated isolated SQLite fixtures", () => {
  const checkout = resolve(import.meta.dirname, "../../..");
  const root = mkdtempSync(join(tmpdir(), "todo-unit-run-"));
  try {
    mkdirSync(join(root, "home"));
    const result = spawnSync(process.execPath, ["--test",
      join(checkout, "packages/built-in-plugins/todo-board/tests/extension.test.mjs")], {
      cwd: checkout,
      env: { PATH: process.env.PATH, HOME: join(root, "home"), TMPDIR: root, PROMI_CHECKOUT: checkout },
      encoding: "utf8", timeout: 30_000,
    });
    expect(result.error, result.stderr).toBeUndefined();
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toMatch(/pass [1-9]\d*\b/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 35_000);
