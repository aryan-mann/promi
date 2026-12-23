// UNRUN. Opt-in built-candidate workflow; not part of ordinary live launch commands.
// Run only in a credential-free isolated candidate after core build. No builds/installs here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { acquireProfileLock } from "@promi/runtime/profile-lock";

for (const name of Object.keys(process.env)) {
  if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Use a credential-free test environment");
}
const repository = resolve(import.meta.dirname, "../../..");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "promi-native-host-")));
const fixture = join(scratch, "bundle");
const markerBytes = '{"format":"promi-native-sqlite","version":1}\n';
const children = new Set();
function file(path, bytes) { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); writeFileSync(path, bytes, { mode: 0o600 }); }
function snapshot(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error("Only snapshot real target/fixture trees");
  return stat.isDirectory()
    ? { mode: stat.mode, entries: Object.fromEntries(readdirSync(path).sort().map(name => [name, snapshot(join(path, name))])) }
    : { mode: stat.mode, bytes: readFileSync(path).toString("base64") };
}
async function port() {
  const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const result = server.address().port;
  await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  return result;
}
function launch(profile, extras = {}, production = true) {
  const env = {
    PATH: process.env.PATH, HOME: join(scratch, "home"),
    PROMI_PROFILE_HOME: profile, PROMI_SHARED_AGENTS_DIR: `${profile}-shared`,
    PROMI_RUNTIME_REGISTRY_DIR: `${profile}-registry/instances`,
    PROMI_PASSWORD: "synthetic-fixture-only", PI_OFFLINE: "1", NO_COLOR: "1",
    ...extras,
  };
  const child = spawn(process.execPath, [join(fixture, "apps/desktop/scripts/dev-browser.mjs"), ...(production ? ["--production"] : [])], {
    cwd: fixture, env, stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let output = "";
  child.stdout.on("data", chunk => { output = (output + chunk).slice(-32768); });
  child.stderr.on("data", () => {}); // Never record credentials/readiness/private diagnostics.
  const closed = new Promise((resolveClose, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => { children.delete(child); resolveClose({ code, signal }); });
  });
  return { child, closed, output: () => output };
}
async function bounded(promise, timeoutMs = 45000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Scratch host workflow timed out")), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}
async function refused(profile, extras = {}, production = true) {
  const host = launch(profile, extras, production);
  const result = await bounded(host.closed);
  assert.equal(result.code, 1); assert.equal(result.signal, null);
  assert.equal(existsSync(`${profile}-shared`), false);
  assert.equal(existsSync(`${profile}-registry`), false);
}
async function ready(host) {
  await bounded((async () => {
    while (!host.output().includes("Ready at:")) {
      if (host.child.exitCode !== null || host.child.signalCode !== null) throw new Error("Scratch browser host failed before readiness");
      await delay(25);
    }
  })());
}
async function stop(host, signal) { host.child.kill(signal); assert.equal((await bounded(host.closed)).code, 0); }

try {
  // Layout only, not a distribution-certification test. No compilation, renderer build or install.
  // Copy actual host code, real compiled preparation graph and real compiled application graph.
  cpSync(join(repository, "apps/desktop/scripts"), join(fixture, "apps/desktop/scripts"), { recursive: true });
  file(join(fixture, "packages/cli-runtime/cli.mjs"), readFileSync(join(repository, "packages/cli-runtime/cli.mjs")));
  file(join(fixture, ".promi-native-launcher-test-fixture"), "scratch-only\n");
  cpSync(join(repository, "packages/core/dist"), join(fixture, "packages/core/dist"), { recursive: true });
  file(join(fixture, "packages/config/src/constants.ts"), readFileSync(join(repository, "packages/config/src/constants.ts")));
  symlinkSync(join(repository, "apps/desktop/node_modules"), join(fixture, "apps/desktop/node_modules"));
  symlinkSync(join(repository, "packages/core/node_modules"), join(fixture, "packages/core/node_modules"));
  // Test-only provider entry; the application, actual lock, listener and stores remain genuine.
  file(join(fixture, "packages/core/dist/serve.mjs"), readFileSync(fileURLToPath(new URL("./fixtures/native-launcher-provider.mjs", import.meta.url))));
  file(join(fixture, "RELEASE.json"), "{}\n");
  file(join(fixture, "apps/desktop/out/renderer/index.html"), "<!doctype html><title>Scratch host</title>");
  assert.equal(existsSync(join(fixture, "packages/core/dist/prepare-native-profile.mjs")), true, "Build the adopted core first");

  // SQL-less legacy state: actual browser invocation, including password opt-out and dev mode.
  // Any accidental password/lifecycle/registry write changes these snapshots or creates siblings.
  for (const [i, relative] of ["config.json", "agent/auth.json", "credentials.age.json", "password-verifier.json", "runtime/instances/old.json", "lifecycle/status.json", "pwa-identities/old.json"].entries()) {
    const profile = join(scratch, `legacy-${i}`);
    file(join(profile, relative), "SYNTHETIC_UNMARKED_STATE\n");
    const before = snapshot(profile);
    await refused(profile, i === 0 ? { PROMI_NO_PASS: "1" } : {}, i !== 1);
    assert.deepEqual(snapshot(profile), before);
  }
  const malformed = join(scratch, "malformed-identity");
  file(join(malformed, "native-profile.v1.json"), '{"format":"promi-native-sqlite","version":999}\n');
  const malformedBefore = snapshot(malformed); await refused(malformed);
  assert.deepEqual(snapshot(malformed), malformedBefore);

  // Source production detection must not create lifecycle data on refusal either.
  rmSync(join(fixture, "RELEASE.json")); file(join(fixture, "pnpm-workspace.yaml"), "packages: []\n");
  const managed = join(scratch, "managed-legacy"); file(join(managed, "config.json"), "UNCHANGED");
  const managedBefore = snapshot(managed); await refused(managed); assert.deepEqual(snapshot(managed), managedBefore);
  file(join(fixture, "RELEASE.json"), "{}\n");

  for (const kind of ["root", "parent"]) {
    const target = join(scratch, `${kind}-target`); file(join(target, "sentinel"), "UNCHANGED");
    const link = join(scratch, `${kind}-link`); symlinkSync(target, link);
    const before = snapshot(target);
    await refused(kind === "root" ? link : join(link, "new-profile"));
    assert.deepEqual(snapshot(target), before); assert.equal(lstatSync(link).isSymbolicLink(), true);
  }
  const busy = join(scratch, "active-owner"); mkdirSync(busy, { mode: 0o700 });
  const ownership = acquireProfileLock(join(busy, "core.lock"));
  try {
    const before = snapshot(busy); await refused(busy);
    assert.deepEqual(snapshot(busy), before); // Real live parent owner was neither killed nor rewritten.
  } finally { ownership.release(); }

  // Missing entry in RELEASE layout must fail BEFORE password/profile writes, never run pnpm.
  const entry = join(fixture, "packages/core/dist/prepare-native-profile.mjs");
  const entryBytes = readFileSync(entry); rmSync(entry);
  const missing = join(scratch, "missing-entry"); await refused(missing); assert.equal(existsSync(missing), false);
  file(entry, entryBytes);

  // The actual host with no unattended password must leave ONLY the genuine identity:
  // preparation ran first, but neither application composition nor later host writers ran.
  const awaitingPassword = join(scratch, "awaiting-password");
  await refused(awaitingPassword, { PROMI_PASSWORD: undefined });
  assert.deepEqual(readdirSync(awaitingPassword), ["native-profile.v1.json"]);
  assert.equal(readFileSync(join(awaitingPassword, "native-profile.v1.json"), "utf8"), markerBytes);
  assert.equal(lstatSync(join(awaitingPassword, "native-profile.v1.json")).mode & 0o777, 0o600);

  // Fresh launcher -> actual parent launcher lease -> password/runtime -> actual core -> restart.
  // The provider fixture asserts the marker and host files exist BEFORE opening the app,
  // and that core.lock is gone. Native startup itself refuses the former unmarked ordering.
  const profile = join(scratch, "fresh"); let verifier; let marker;
  for (let attempt = 0; attempt < 2; attempt++) {
    const listenPort = await port(); const host = launch(profile, { PROMI_PORT: String(listenPort), ...(attempt ? { PROMI_PASSWORD: undefined } : {}) });
    await ready(host);
    await bounded((async () => {
      const registry = join(`${profile}-registry`, "instances");
      while (JSON.parse(readFileSync(join(registry, readdirSync(registry)[0]), "utf8")).state !== "running") await delay(10);
    })());
    // The real host retains the actual parent factory lease after actual core handoff.
    assert.throws(() => acquireProfileLock(join(profile, "launcher.lock")), /already open/);
    if (attempt === 0) {
      const passwordBefore = readFileSync(join(profile, "password-verifier.json"));
      const sharedBefore = snapshot(`${profile}-shared`);
      const registryBefore = snapshot(`${profile}-registry`);
      const ownerBefore = readFileSync(join(profile, "launcher.lock", "owner.json"));
      const contender = launch(profile, { PROMI_PASSWORD: "synthetic-must-not-rotate", PROMI_PORT: String(await port()) });
      assert.deepEqual(await bounded(contender.closed), { code: 1, signal: null });
      assert.deepEqual(readFileSync(join(profile, "password-verifier.json")), passwordBefore);
      assert.deepEqual(snapshot(`${profile}-shared`), sharedBefore);
      assert.deepEqual(snapshot(`${profile}-registry`), registryBefore);
      assert.deepEqual(readFileSync(join(profile, "launcher.lock", "owner.json")), ownerBefore);
    }
    const identity = join(profile, "native-profile.v1.json");
    assert.equal(readFileSync(identity, "utf8"), markerBytes);
    assert.equal(lstatSync(identity).mode & 0o777, 0o600);
    const saved = readFileSync(join(profile, "password-verifier.json"));
    if (attempt) { assert.deepEqual(saved, verifier); assert.deepEqual(readFileSync(identity), marker); }
    else { verifier = saved; marker = readFileSync(identity); }
    assert.equal(existsSync(join(profile, "promi.sqlite")), true);
    assert.equal(existsSync(join(profile, "conversations.v1.sqlite")), true);
    const origin = `http://127.0.0.1:${listenPort}`;
    const login = await fetch(`${origin}/__promi/login`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ password: "synthetic-fixture-only" }) });
    assert.equal(login.status, 204);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const connectionResponse = await fetch(`${origin}/__promi/connection`, { headers: { Cookie: cookie } });
    assert.equal(connectionResponse.status, 200);
    const connection = await connectionResponse.json(); // Kept in memory, never printed/persisted.
    assert.equal(typeof connection.serverId, "string");
    assert.equal(connection.httpOrigin, origin); // Host deliberately rewrites production origins.
    // Provider fixture checked the actual listener's authenticated health before its envelope.
    await stop(host, attempt ? "SIGINT" : "SIGTERM");
    assert.equal(existsSync(join(profile, "launcher.lock")), false);
    assert.equal(existsSync(join(profile, "core.lock")), false);
    const registry = join(`${profile}-registry`, "instances");
    assert.equal(readdirSync(registry).length, 1);
    assert.equal(JSON.parse(readFileSync(join(registry, readdirSync(registry)[0]), "utf8")).state, "stopped");
  }
  // Deterministic CLI gate uses genuine raw-mode prompts and this same owned fixture.
  // Python 3 stdlib is an explicit prerequisite of this opt-in scratch workflow.
  const pty = spawn("python3", [join(import.meta.dirname, "native-launcher-cli-pty.py"), fixture, process.execPath], {
    cwd: fixture, env: { PATH: process.env.PATH, HOME: join(scratch, "home") }, stdio: ["ignore", "ignore", "inherit"],
  });
  children.add(pty);
  await bounded(new Promise((resolvePty, reject) => {
    pty.once("error", reject);
    pty.once("close", (code, signal) => {
      children.delete(pty);
      if (code === 0 && signal === null) resolvePty();
      else reject(new Error("Scratch CLI PTY ownership test failed (private output withheld)"));
    });
  }), 180000);
} finally {
  // Only children this scratch test spawned, never PIDs read from a profile.
  await Promise.all([...children].map(async child => { const closed = once(child, "close"); child.kill("SIGTERM"); await bounded(closed); }));
  rmSync(scratch, { recursive: true, force: true });
}
