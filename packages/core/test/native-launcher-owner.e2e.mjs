// UNRUN. Explicit built-candidate test only. No browser, accounts, builds or services.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { acquireProfileLock } from "@promi/runtime/profile-lock";
import { acquireNativeLauncherProfile, nativeLauncherPaths } from "../dist/prepare-native-profile.mjs";
const repository = resolve(import.meta.dirname, "../../..");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "promi-launcher-owner-")));
const children = new Set();
for (const name of Object.keys(process.env)) {
  if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Use a credential-free test environment");
}
function env(name) {
  return { PATH: process.env.PATH, HOME: scratch, PROMI_PROFILE_HOME: join(scratch, name), PROMI_SHARED_AGENTS_DIR: join(scratch, `${name}-shared`), PROMI_RUNTIME_REGISTRY_DIR: join(scratch, `${name}-registry`, "instances"), PROMI_PASSWORD: "synthetic-first-password", NO_COLOR: "1" };
}
function launch(environment) {
  const child = spawn(process.execPath, [join(import.meta.dirname, "fixtures/native-launcher-writer.mjs"), repository], { cwd: repository, env: environment, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  children.add(child);
  const closed = new Promise((resolveClose, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => { children.delete(child); resolveClose({ code, signal }); });
  });
  const written = new Promise((resolveWritten, reject) => {
    child.once("message", message => message.state === "written" ? resolveWritten() : reject(new Error("Unexpected scratch gate")));
    child.once("close", () => reject(new Error("Scratch writer exited before gate")));
  });
  // A refused writer has no gate; callers can intentionally observe only closed.
  written.catch(() => {});
  return { child, closed, written };
}
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Scratch writer timed out")), 15000); })]); }
  finally { clearTimeout(timer); }
}
async function probe(environment) {
  const child = spawn(process.execPath, [join(repository, "packages/core/dist/prepare-native-profile.mjs")], { cwd: repository, env: environment, stdio: "ignore" });
  children.add(child);
  return bounded(new Promise((resolveClose, reject) => {
    child.once("error", reject);
    child.once("close", code => { children.delete(child); resolveClose(code); });
  }));
}
try {
  // Importing the minimal entry above must not touch even an explicitly selected root.
  const inert = env("inert");
  const imported = spawn(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("../dist/prepare-native-profile.mjs", import.meta.url).href)})`], { env: inert, stdio: "ignore" });
  children.add(imported);
  await bounded(new Promise((resolveClose, reject) => {
    imported.once("error", reject);
    imported.once("close", code => { children.delete(imported); code === 0 ? resolveClose() : reject(new Error("Inert import failed")); });
  }));
  assert.equal(existsSync(inert.PROMI_PROFILE_HOME), false);

  for (const action of ["stop", "fail", "exit"]) {
    const environment = env(`writer-${action}`), profile = environment.PROMI_PROFILE_HOME;
    const first = launch(environment); await bounded(first.written);
    const ownerPath = join(profile, "launcher.lock", "owner.json");
    const ownerBytes = readFileSync(ownerPath);
    // Directly consult the actual primitive, not JSON readiness/name/token as authority.
    assert.throws(() => acquireProfileLock(join(profile, "launcher.lock")), /already open/);
    assert.equal(existsSync(join(profile, "core.lock")), false);
    const verifier = readFileSync(join(profile, "password-verifier.json"));
    const registry = environment.PROMI_RUNTIME_REGISTRY_DIR;
    const manifest = join(registry, readdirSync(registry)[0]);
    const before = readFileSync(manifest);
    const second = launch({ ...environment, PROMI_PASSWORD: "synthetic-must-not-rotate" });
    assert.deepEqual(await bounded(second.closed), { code: 1, signal: null });
    assert.deepEqual(readFileSync(join(profile, "password-verifier.json")), verifier);
    assert.deepEqual(readFileSync(manifest), before);
    assert.deepEqual(readFileSync(ownerPath), ownerBytes);
    assert.equal(existsSync(environment.PROMI_SHARED_AGENTS_DIR), false);
    // Real format-only child admission still works while parent metadata lease survives.
    assert.equal(await probe(environment), 0);
    assert.deepEqual(readFileSync(ownerPath), ownerBytes);
    assert.equal(existsSync(join(profile, "core.lock")), false);
    first.child.send(action);
    assert.deepEqual(await bounded(first.closed), { code: action === "stop" ? 0 : 1, signal: null });
    assert.equal(existsSync(join(profile, "launcher.lock")), false);
    assert.equal(existsSync(join(profile, "core.lock")), false);
    assert.equal(existsSync(`${profile}-changed`), false);
    if (action === "stop") assert.equal(JSON.parse(readFileSync(manifest, "utf8")).state, "stopped");
  }

  // Every relevant external root is checked before even the fresh root/marker mutation.
  for (const key of ["PROMI_SHARED_AGENTS_DIR", "PROMI_RUNTIME_REGISTRY_DIR"]) {
    const environment = env(`bad-root-${key}`);
    const target = join(scratch, `target-${key}`); mkdirSync(target, { mode: 0o700 });
    writeFileSync(join(target, "sentinel"), "UNCHANGED", { mode: 0o600 });
    const link = join(scratch, `link-${key}`); symlinkSync(target, link);
    const writer = launch({ ...environment, [key]: link });
    assert.deepEqual(await bounded(writer.closed), { code: 1, signal: null });
    assert.equal(existsSync(environment.PROMI_PROFILE_HOME), false);
    assert.deepEqual(readdirSync(target), ["sentinel"]);
  }

  // Ownerchecked canonical paths, actual current-PID owners, no injected readers/liveness.
  const saved = { ...process.env };
  try {
    for (const name of ["PROMI_PROFILE_HOME", "PROMI_SHARED_AGENTS_DIR", "PROMI_RUNTIME_REGISTRY_DIR"]) process.env[name] = env("unsafe")[name];
    const paths = nativeLauncherPaths();
    const live = acquireNativeLauncherProfile(paths);
    try { assert.throws(() => acquireNativeLauncherProfile(paths), /already open/); }
    finally { live.release(); }
    const foreign = join(scratch, "foreign"); mkdirSync(foreign, { mode: 0o700 });
    const actual = acquireProfileLock(join(foreign, "lock"));
    try {
      const target = join(actual.path, "owner.json"), original = readFileSync(target);
      for (const lockName of ["core.lock", "launcher.lock"]) {
        for (const kind of ["directory-link", "owner-link", "owner-hardlink", "malformed"]) {
          const lockPath = join(paths.root, lockName);
          if (kind === "directory-link") symlinkSync(actual.path, lockPath);
          else {
            mkdirSync(lockPath, { mode: 0o700 });
            if (kind === "owner-link") symlinkSync(target, join(lockPath, "owner.json"));
            else if (kind === "owner-hardlink") linkSync(target, join(lockPath, "owner.json"));
            else writeFileSync(join(lockPath, "owner.json"), '{"version":1,"pid":1,"token":"../../escape","acquiredAt":"x"}', { mode: 0o600 });
          }
          assert.throws(() => acquireNativeLauncherProfile(paths), /Unsafe native profile path/);
          assert.deepEqual(readFileSync(target), original);
          rmSync(lockPath, { recursive: true, force: true });
        }
      }
      assert.throws(() => acquireProfileLock(actual.path), /already open/);
    } finally { actual.release(); }
    // A launcher lock on an unmarked root is NEVER treated as inert format state.
    rmSync(join(paths.root, "native-profile.v1.json"));
    const orphan = acquireProfileLock(join(paths.root, "launcher.lock"));
    try { assert.throws(() => acquireNativeLauncherProfile(paths), /requires explicit migration/); }
    finally { orphan.release(); }
    assert.equal(existsSync(join(paths.root, "native-profile.v1.json")), false);
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
} finally {
  await Promise.all([...children].map(child => new Promise(resolveClose => { child.once("close", resolveClose); child.kill("SIGTERM"); })));
  rmSync(scratch, { recursive: true, force: true });
}
