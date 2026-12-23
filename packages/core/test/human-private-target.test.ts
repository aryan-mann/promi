/** ALL UNRUN. Actual resolver and actual stage/owner; transparent FS observation only. */
import { afterEach, expect, it } from "vitest";
import { join } from "node:path";
import { humanPrivatePaths, openHumanPrivateStage } from "../src/core/vault/human-private-stage.js";
import { installDefaultAudit } from "./fixtures/human-private-default-audit.mjs";
import { targetFixture } from "./human-private-target-fixture.js";
const cleanup: Array<() => unknown | Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
it.each([false, true])("actual requested root is exact; eligible default is never read/written/claimed (protected=%s)", async includeDefault => {
  const f = await targetFixture(); cleanup.push(f.dispose);
  const operations: string[] = [], metadata: string[] = [];
  const restore = installDefaultAudit(f.defaultRoot, (op, rootOnly) => {
    (rootOnly && op === "realpathSync" ? metadata : operations).push(op);
  }); cleanup.push(restore);
  const paths = humanPrivatePaths(f.requested, f.home);
  expect(paths.root).toBe(f.requested); expect(paths.home).toBe(f.home);
  expect(paths.agentDir).toBe(join(f.requested, "agent"));
  expect(paths.vaultFile).toBe(join(f.requested, "credentials.age.json"));
  expect(paths.configFile).toBe(join(f.requested, "config.json"));
  expect(paths.coreLockDir).toBe(join(f.requested, "core.lock"));
  const stage = openHumanPrivateStage({ paths, requestedRoot: f.requested, recover: false,
    origin: "http://127.0.0.1:47123", protectedRoots: includeDefault ? [...f.protectedRoots, f.defaultRoot] : f.protectedRoots });
  await stage.close();
  expect(operations).toEqual([]); // ZERO default profile reads/writes/claims.
  expect(metadata).toEqual(includeDefault ? ["realpathSync"] : []); // Explicit protection-root canonical check only.
}, 300_000);
it("root mismatch or derived path substitution refuses purely, before verifier reads, claims or default IO", async () => {
  const f = await targetFixture(); cleanup.push(f.dispose);
  const operations: string[] = [], restore = installDefaultAudit(f.defaultRoot, op => operations.push(op)); cleanup.push(restore);
  const wrong = humanPrivatePaths(f.defaultRoot, f.home);
  for (const paths of [wrong, { ...f.paths, vaultFile: wrong.vaultFile }, { ...f.paths, coreLockDir: wrong.coreLockDir }, { ...f.paths, authFile: wrong.authFile }]) {
    expect(() => openHumanPrivateStage({ paths, requestedRoot: f.requested, recover: false,
      protectedRoots: f.protectedRoots, origin: "http://127.0.0.1:47123" })).toThrow();
  }
  expect(operations).toEqual([]);
}, 300_000);
