// UNRUN. Actual TemporaryToolsRegistry + controlled loopback MCP subprocess fixture.
// These are registry regressions, not end-to-end application/permission-owner evidence.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { ProductConfigStore } from "../src/core/config/store.js";
import { TemporaryToolsRegistry } from "../src/core/system/temporary-tools/registry.js";
import type { TemporaryToolCallOptions } from "../src/core/system/temporary-tools/host.js";

const fixture = fileURLToPath(new URL("./fixtures/temporary-guard-server.mjs", import.meta.url));
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const event = z.object({ event: z.string(), caller: z.string().optional(), version: z.string() });
function setup() {
  const root = mkdtempSync(join(tmpdir(), "temporary-physical-guard-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const wrapper = join(root, "server.mjs");
  writeFileSync(wrapper, `import ${JSON.stringify(pathToFileURL(fixture).href)};\n`);
  const directory = join(root, "registry");
  const registries: TemporaryToolsRegistry[] = [];
  const open = () => { const registry = new TemporaryToolsRegistry(directory); registries.push(registry); return registry; };
  cleanup.push(async () => {
    for (const name of ["block-parent", "block-child"]) rmSync(join(root, name), { force: true });
    for (const registry of registries.reverse()) await registry.close();
  });
  const registry = open();
  const request = { name: "echo", command: ["node", wrapper, root, "one"], cwd: root };
  const beforeStart = () => { if (config.snapshot().value.sandbox.enabled) throw new Error("sandbox protection is enabled"); };
  const source = new AbortController();
  const assertCurrent = () => source.signal.throwIfAborted();
  const grant = { chatId: "chat", tools: [{ name: "echo", config: { root } }], agentId: "child", agentType: "worker", workspace: root };
  const events = () => existsSync(join(root, "events.jsonl"))
    ? readFileSync(join(root, "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(line => event.parse(JSON.parse(line))) : [];
  const start = async () => {
    config.update({ sandbox: { enabled: false } });
    return registry.start("chat", request, async () => true, undefined, beforeStart);
  };
  return { root, wrapper, registry, config, open, request, grant, beforeStart, source, assertCurrent, events, start };
}

it("preserves unguarded legacy parent/child calls and real distinct caller tokens", async () => {
  const f = setup(); await f.start();
  const parent = await f.registry.callAsParent("chat", "echo", "whoami", {});
  const child = await f.registry.callAsChild("child-session", f.grant, "echo", "whoami", {});
  expect(parent.isError).toBe(false); expect(child.isError).toBe(false);
  expect(f.events().filter(e => e.event === "dispatch").map(e => e.caller)).toEqual(["parent", "child"]);
}, 30_000);

it("does not restart retained approved registrations for parent, child or config validation while real config sandbox is on", async () => {
  const f = setup(), first = await f.start(); await f.registry.close();
  f.config.update({ sandbox: { enabled: true } });
  const reopened = f.open();
  const options: TemporaryToolCallOptions = { expectedHash: first.hash, assertCurrent: f.assertCurrent, beforeStart: f.beforeStart };
  await expect(reopened.callAsParent("chat", "echo", "whoami", {}, options)).rejects.toThrow(/sandbox/);
  await expect(reopened.callAsChild("child-session", f.grant, "echo", "whoami", {}, options)).rejects.toThrow(/sandbox/);
  await expect(reopened.validateChildConfig("chat", f.grant.tools[0]!, f.beforeStart, { expectedHash: first.hash, assertCurrent: f.assertCurrent })).rejects.toThrow(/sandbox/);
  expect(f.events().filter(e => e.event === "start")).toHaveLength(1);
  expect(f.events().filter(e => e.event === "dispatch")).toHaveLength(0);
  // The same approved definition is still usable after the person turns protection off.
  f.config.update({ sandbox: { enabled: false } });
  await reopened.callAsChild("child-session", f.grant, "echo", "whoami", {}, options);
  expect(f.events().filter(e => e.event === "start")).toHaveLength(2);
  expect(f.events().filter(e => e.event === "dispatch").map(e => e.caller)).toEqual(["child"]);
}, 30_000);

it("rechecks cancellation at physical spawn after asynchronous port allocation, not only before approval", async () => {
  const f = setup(); f.config.update({ sandbox: { enabled: false } });
  const cancellation = new AbortController();
  const beforeStart = () => {
    f.beforeStart();
    // The actual registry exposes starting only after freePort returns, immediately
    // before spawn. Cancel in that host guard and prove no subprocess started.
    if (f.registry.list("chat")[0]?.status === "starting") cancellation.abort(new Error("cancel at physical boundary"));
    cancellation.signal.throwIfAborted();
  };
  await expect(f.registry.start("chat", f.request, async () => true, cancellation.signal, beforeStart)).rejects.toThrow(/cancel at physical boundary/);
  expect(f.events()).toEqual([]);
}, 30_000);

it("rechecks the actual sandbox setting after approval instead of trusting its entry-time value", async () => {
  const f = setup(); f.config.update({ sandbox: { enabled: false } });
  let approve!: (value: boolean) => void;
  const answer = new Promise<boolean>(resolve => { approve = resolve; });
  let requested!: () => void;
  const requestedPromise = new Promise<void>(resolve => { requested = resolve; });
  const starting = f.registry.start("chat", f.request, async () => { requested(); return answer; }, undefined, f.beforeStart);
  const outcome = starting.then(() => "unexpected", () => "denied");
  await requestedPromise; f.config.update({ sandbox: { enabled: true } }); approve(true);
  expect(await outcome).toBe("denied"); expect(f.events()).toEqual([]);
}, 30_000);

it("checks a caller cancelled behind a queued start before dispatching either root or child", async () => {
  const f = setup(); writeFileSync(join(f.root, "block-parent"), "block");
  const starting = f.start();
  await vi.waitFor(() => expect(existsSync(join(f.root, "waiting-parent"))).toBe(true), { timeout: 10_000 });
  const cancelled = new AbortController();
  const options = { signal: cancelled.signal, assertCurrent: f.assertCurrent, beforeStart: f.beforeStart };
  const parent = f.registry.callAsParent("chat", "echo", "whoami", {}, options).then(() => "unexpected", () => "denied");
  const child = f.registry.callAsChild("session", f.grant, "echo", "whoami", {}, options).then(() => "unexpected", () => "denied");
  cancelled.abort(new Error("cancelled while queued")); rmSync(join(f.root, "block-parent"));
  await starting;
  expect(await parent).toBe("denied"); expect(await child).toBe("denied");
  expect(f.events().filter(e => e.event === "dispatch")).toEqual([]);
}, 30_000);

it("refuses the old frozen hash when an explicit replacement was queued ahead of root/child dispatch", async () => {
  const f = setup(), first = await f.start();
  appendFileSync(f.wrapper, "// reviewed version two\n");
  const replacement = f.registry.restart("chat", "echo", f.beforeStart);
  const options = { expectedHash: first.hash, assertCurrent: f.assertCurrent, beforeStart: f.beforeStart };
  const parent = f.registry.callAsParent("chat", "echo", "whoami", {}, options).then(() => "unexpected", () => "denied");
  const child = f.registry.callAsChild("session", f.grant, "echo", "whoami", {}, options).then(() => "unexpected", () => "denied");
  const next = await replacement; expect(next.hash).not.toBe(first.hash);
  expect(await parent).toBe("denied"); expect(await child).toBe("denied");
  expect(f.events().filter(e => e.event === "dispatch")).toEqual([]);
  await f.registry.callAsParent("chat", "echo", "whoami", {}, { ...options, expectedHash: next.hash });
  expect(f.events().filter(e => e.event === "dispatch")).toHaveLength(1);
  await f.registry.close();
  const reopened = f.open(), starts = f.events().filter(e => e.event === "start").length;
  await expect(reopened.callAsParent("chat", "echo", "whoami", {}, options)).rejects.toThrow(/version changed/);
  await expect(reopened.callAsChild("session", f.grant, "echo", "whoami", {}, options)).rejects.toThrow(/version changed/);
  expect(f.events().filter(e => e.event === "start")).toHaveLength(starts);
}, 30_000);

it("rechecks pinned command bytes even when the running definition still has the expected hash", async () => {
  const f = setup(), first = await f.start(); appendFileSync(f.wrapper, "// changed without explicit restart\n");
  const options = { expectedHash: first.hash, assertCurrent: f.assertCurrent, beforeStart: f.beforeStart };
  await expect(f.registry.callAsParent("chat", "echo", "whoami", {}, options)).rejects.toThrow(/version changed/);
  await expect(f.registry.callAsChild("session", f.grant, "echo", "whoami", {}, options)).rejects.toThrow(/version changed/);
  expect(f.events().filter(e => e.event === "dispatch")).toEqual([]);
}, 30_000);

it("rejects a same-hash server incarnation replaced while child initialization was awaiting", async () => {
  const f = setup(), first = await f.start(); writeFileSync(join(f.root, "block-child"), "block");
  const call = f.registry.callAsChild("session", f.grant, "echo", "whoami", {}, {
    expectedHash: first.hash, assertCurrent: f.assertCurrent, beforeStart: f.beforeStart,
  }).then(() => "unexpected", () => "denied");
  await vi.waitFor(() => expect(existsSync(join(f.root, "waiting-child"))).toBe(true), { timeout: 10_000 });
  const replacement = f.registry.restart("chat", "echo", f.beforeStart);
  await vi.waitFor(() => expect(f.registry.list("chat")[0]?.status).toBe("stopping"));
  rmSync(join(f.root, "block-child"));
  expect(await call).toBe("denied"); expect((await replacement).hash).toBe(first.hash);
  expect(f.events().filter(e => e.event === "dispatch")).toEqual([]);
}, 30_000);

it("checks original source after child session initialization, before physical tool dispatch", async () => {
  const f = setup(), first = await f.start(); writeFileSync(join(f.root, "block-child"), "block");
  const call = f.registry.callAsChild("session", f.grant, "echo", "whoami", {}, {
    expectedHash: first.hash, assertCurrent: f.assertCurrent, beforeStart: f.beforeStart,
  }).then(() => "unexpected", () => "denied");
  await vi.waitFor(() => expect(existsSync(join(f.root, "waiting-child"))).toBe(true), { timeout: 10_000 });
  f.source.abort(new Error("original source retired")); rmSync(join(f.root, "block-child"));
  expect(await call).toBe("denied");
  expect(f.events().filter(e => e.event === "dispatch")).toEqual([]);
}, 30_000);

it("aborts a child's pending real MCP initialization without dispatching its tool", async () => {
  const f = setup(), first = await f.start(); writeFileSync(join(f.root, "block-child"), "block");
  const cancellation = new AbortController();
  const call = f.registry.callAsChild("session", f.grant, "echo", "whoami", {}, {
    signal: cancellation.signal, expectedHash: first.hash, assertCurrent: f.assertCurrent, beforeStart: f.beforeStart,
  }).then(() => "unexpected", () => "denied");
  await vi.waitFor(() => expect(existsSync(join(f.root, "waiting-child"))).toBe(true), { timeout: 10_000 });
  cancellation.abort(new Error("cancel handshake"));
  expect(await call).toBe("denied"); rmSync(join(f.root, "block-child"));
  expect(f.events().filter(e => e.event === "dispatch")).toEqual([]);
}, 30_000);
