// ALL UNRUN. Actual factory acquisitions; synthetic private trees only.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { acquireProfileLock, assertAcquiredProfileLock } from "../src/profile-lock.js";

function fixture(run: (root: string) => void) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "promi-private-lock-")));
  try { run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

it("released genuine object cannot authorize a same-PID, same-token reacquisition by overwriting its method", () => fixture(root => {
  const path = join(root, "core.lock");
  // Equal owner DATA is deliberate: private acquisition state must still reject old.
  const options = { token: "same-token", now: () => new Date("2025-01-01T00:00:00.000Z") };
  const old = acquireProfileLock(path, options), originalRelease = old.release;
  const bytes = fs.readFileSync(join(path, "owner.json"));
  old.release(); old.assertCurrent = () => {};
  expect(() => assertAcquiredProfileLock(old)).toThrow();
  const current = acquireProfileLock(path, options);
  try {
    expect(fs.readFileSync(join(path, "owner.json"))).toEqual(bytes);
    expect(() => assertAcquiredProfileLock(old)).toThrow();
    originalRelease(); // Idempotent released cleanup, never removal of the new claim.
    assertAcquiredProfileLock(current);
    expect(fs.readFileSync(join(path, "owner.json"))).toEqual(bytes);
  } finally { current.release(); }
}));

it.each([false, true])("private release and factory assertion reject owner loss despite public no-op (previously observed=%s)", observed => fixture(root => {
  const path = join(root, "core.lock"), lock = acquireProfileLock(path), release = lock.release;
  const owner = join(path, "owner.json"), data = JSON.parse(fs.readFileSync(owner, "utf8"));
  data.token = "foreign-token"; fs.writeFileSync(owner, JSON.stringify(data));
  const foreign = fs.readFileSync(owner);
  if (observed) expect(() => lock.assertCurrent()).toThrow();
  lock.assertCurrent = () => {};
  expect(() => assertAcquiredProfileLock(lock)).toThrow();
  expect(() => release()).toThrow();
  expect(fs.readFileSync(owner)).toEqual(foreign);
}));

it("factory assertion never invokes an overwritten public callback", () => fixture(root => {
  const lock = acquireProfileLock(join(root, "core.lock"));
  lock.assertCurrent = () => { throw new Error("public callback was invoked"); };
  expect(() => assertAcquiredProfileLock(lock)).not.toThrow();
  expect(() => lock.release()).not.toThrow();
  lock.assertCurrent = () => {};
  expect(() => assertAcquiredProfileLock(lock)).toThrow();
}));

it.each(["value", "accessor"])("path overwrite %s is rejected and loss stays latched after restoring path", mode => fixture(root => {
  const path = join(root, "core.lock"), lock = acquireProfileLock(path), owner = join(path, "owner.json");
  const bytes = fs.readFileSync(owner); let getterCalls = 0;
  if (mode === "value") Object.defineProperty(lock, "path", { value: join(root, "other.lock"), configurable: true });
  else Object.defineProperty(lock, "path", { get: () => { getterCalls++; return path; }, configurable: true });
  lock.assertCurrent = () => {};
  expect(() => assertAcquiredProfileLock(lock)).toThrow();
  Object.defineProperty(lock, "path", { value: path, configurable: true, writable: true });
  expect(() => assertAcquiredProfileLock(lock)).toThrow();
  expect(() => lock.release()).toThrow();
  expect(getterCalls).toBe(0); expect(fs.readFileSync(owner)).toEqual(bytes);
}));

it("a structural lookalike cannot borrow factory authority or run its public assertion", () => fixture(root => {
  const lock = acquireProfileLock(join(root, "core.lock")); let called = false;
  try {
    const lookalike = { path: lock.path, assertCurrent() { called = true; }, release() {} };
    expect(() => assertAcquiredProfileLock(lookalike)).toThrow(); expect(called).toBe(false);
    assertAcquiredProfileLock(lock);
  } finally { lock.release(); }
}));
