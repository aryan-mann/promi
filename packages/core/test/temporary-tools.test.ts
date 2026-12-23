import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { TemporaryToolApprover } from "../src/core/system/temporary-tools/host.js";
import { fingerprintCommand, TemporaryToolsRegistry } from "../src/core/system/temporary-tools/registry.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/temporary-tool-server.mjs", import.meta.url));
const CHAT = "chat-1";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "promi-temporary-tools-"));
  const cwd = join(root, "workspace");
  const registryDir = join(root, "registry");
  // A local wrapper gives each test a file it can change without copying the fixture away from
  // the package's node_modules.
  const server = join(root, "server.mjs");
  writeFileSync(server, `import ${JSON.stringify(pathToFileURL(FIXTURE).href)};\n`);
  const registry = new TemporaryToolsRegistry(registryDir);
  cleanups.push(async () => {
    await registry.close();
    rmSync(root, { recursive: true, force: true });
  });
  const approve = vi.fn<TemporaryToolApprover>(async () => true);
  return { root, cwd: root, registryDir, server, registry, approve, workspace: cwd };
}

function structured(outcome: { structuredContent?: unknown }): Record<string, unknown> {
  return outcome.structuredContent as Record<string, unknown>;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("temporary tools registry", () => {
  it("revokes reservations by identity without revoking a replacement ID", async () => {
    const { registry } = setup();
    const grant = { chatId: CHAT, agentId: "child", agentType: "worker", workspace: "/scratch", tools: [] };
    const old = registry.recordChildGrant("parent", grant);
    await registry.releaseChild("child-session");
    expect(registry.childGrant("parent", "child")).toBeDefined();
    old();
    expect(registry.childGrant("parent", "child")).toBeUndefined();
    const next = registry.recordChildGrant("parent", grant);
    const replacement = registry.childGrant("parent", "child");
    old();
    expect(registry.childGrant("parent", "child")).toBe(replacement);
    next();
    next();
    expect(registry.childGrant("parent", "child")).toBeUndefined();
  });

  it("clears only deleted-chat reservations and refuses late preflight publication", async () => {
    const { registry } = setup();
    const grant = { chatId: CHAT, agentId: "child", agentType: "worker", workspace: "/scratch", tools: [] };
    registry.recordChildGrant("parent", grant);
    registry.recordChildGrant("other-parent", { ...grant, chatId: "other" });
    await registry.removeChat(CHAT);
    expect(registry.childGrant("parent", "child")).toBeUndefined();
    expect(registry.childGrant("other-parent", "child")).toBeDefined();
    expect(() => registry.recordChildGrant("parent", grant)).toThrow(/closed/);
    await registry.close();
    expect(registry.childGrant("other-parent", "child")).toBeUndefined();
    expect(() => registry.recordChildGrant("late", { ...grant, chatId: "other" })).toThrow(/closed/);
  });

  it("chat removal revokes its child tokens without revoking another chat's tokens", async () => {
    const { cwd, server, registry, approve } = setup();
    const request = { name: "echo", command: ["node", server], cwd };
    await registry.start(CHAT, request, approve);
    const other = await registry.start("other", request, approve);
    for (const chatId of [CHAT, "other"]) {
      registry.recordChildGrant(chatId, {
        chatId, agentId: "child", agentType: "worker", workspace: cwd, tools: [{ name: "echo" }],
      });
      await registry.callAsChild("shared-child-session", registry.childGrant(chatId, "child")!, "echo", "whoami", {});
    }
    await registry.removeChat(CHAT);
    expect(registry.list("other")[0]?.subagentSessions).toBe(1);
    await registry.close();
    const callers = JSON.parse(readFileSync(join(other.logFile, "..", "callers.json"), "utf8"));
    expect(Object.keys(callers)).toHaveLength(1); // parent only; close revoked the remaining child
  }, 30_000);

  it("starts a server once after approval and gives the chat and each subagent its own identity", async () => {
    const { cwd, server, registry, approve } = setup();
    const command = ["node", server];

    const started = await registry.start(CHAT, { name: "echo", command, cwd }, approve);
    expect(started.status).toBe("running");
    expect(started.tools.map((tool) => tool.name).sort()).toEqual(["fail", "slow", "whoami"]);
    expect(started.pinnedFiles).toEqual([server]);
    expect(approve).toHaveBeenCalledTimes(1);

    const again = await registry.start(CHAT, { name: "echo", command, cwd }, approve);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(again.startedAt).toBe(started.startedAt);

    const parent = structured(await registry.callAsParent(CHAT, "echo", "whoami", { note: "hi" }));
    expect(parent).toMatchObject({ caller_id: "parent", agent_type: "chat", parent_chat_id: CHAT, note: "hi" });

    const grant = (agentId: string) => ({
      chatId: CHAT,
      tools: [{ name: "echo", config: { root: `/tmp/${agentId}` } }],
      agentId,
      agentType: "worker",
      workspace: `/tmp/${agentId}`,
    });
    await registry.validateChildConfig(CHAT, grant("sample-a").tools[0]!);
    await registry.validateChildConfig(CHAT, grant("sample-b").tools[0]!);
    const sampleAGrant = grant("sample-a");
    registry.recordChildGrant("parent-session", sampleAGrant);
    registry.recordChildGrant("parent-session", grant("sample-b"));
    expect(() => registry.recordChildGrant("parent-session", grant("sample-a"))).toThrow(
      /grant already exists/,
    );
    sampleAGrant.tools[0]!.config.root = "/tmp/mutated-after-recording";
    const a = registry.childGrant("parent-session", "sample-a")!;
    const b = registry.childGrant("parent-session", "sample-b")!;
    expect(Object.isFrozen(a.tools[0]?.config)).toBe(true);
    const first = structured(await registry.callAsChild("child-a", a, "echo", "whoami", {}));
    const second = structured(await registry.callAsChild("child-b", b, "echo", "whoami", {}));
    expect(first).toMatchObject({
      caller_id: "sample-a",
      agent_type: "worker",
      workspace: "/tmp/sample-a",
      grant_config: { root: "/tmp/sample-a" },
    });
    expect(second).toMatchObject({ caller_id: "sample-b", grant_config: { root: "/tmp/sample-b" } });
    expect(first.server_pid).toBe(parent.server_pid);
    expect(second.server_pid).toBe(parent.server_pid);
    expect(registry.list(CHAT)[0]?.subagentSessions).toBe(2);

    await expect(registry.callAsChild("child-a", a, "other", "whoami", {})).rejects.toThrow(/not granted/);

    await registry.releaseChild("child-a");
    expect(registry.list(CHAT)[0]?.subagentSessions).toBe(1);
    const callers = JSON.parse(readFileSync(join(started.logFile, "..", "callers.json"), "utf8")) as Record<string, { caller_id: string }>;
    expect(Object.values(callers).map((caller) => caller.caller_id).sort()).toEqual(["parent", "sample-b"]);
  }, 30_000);

  it("validates per-child config before use and treats a missing config resource as strictly empty", async () => {
    const { cwd, server, registry, approve } = setup();
    await registry.start(CHAT, { name: "configured", command: ["node", server], cwd }, approve);

    await expect(
      registry.validateChildConfig(CHAT, { name: "configured", config: { root: "" } }),
    ).rejects.toThrow(/rejected.*config\.root must be a non-empty string/);
    await expect(
      registry.validateChildConfig(CHAT, { name: "configured", config: { root: "/tmp/sample" } }),
    ).resolves.toBeUndefined();

    await registry.start(
      CHAT,
      {
        name: "configured-template",
        command: ["env", "TEMPORARY_TOOL_FIXTURE_CONFIG_TEMPLATE=1", "node", server],
        cwd,
      },
      approve,
    );
    await expect(
      registry.validateChildConfig(CHAT, {
        name: "configured-template",
        config: { root: "/tmp/template-sample" },
      }),
    ).resolves.toBeUndefined();

    await registry.start(
      CHAT,
      {
        name: "strict-empty",
        command: ["env", "TEMPORARY_TOOL_FIXTURE_NO_CONFIG=1", "node", server],
        cwd,
      },
      approve,
    );
    await expect(
      registry.validateChildConfig(CHAT, { name: "strict-empty" }),
    ).resolves.toBeUndefined();
    await expect(
      registry.validateChildConfig(CHAT, { name: "strict-empty", config: { root: "/tmp/sample" } }),
    ).rejects.toThrow(/does not expose promi:\/\/temporary-tool\/config.*must be empty/);
  }, 30_000);

  it("reports tool errors and forwards progress", async () => {
    const { cwd, server, registry, approve } = setup();
    await registry.start(CHAT, { name: "echo", command: ["node", server], cwd }, approve);

    const failed = await registry.callAsParent(CHAT, "echo", "fail", {});
    expect(failed.isError).toBe(true);

    const progress: string[] = [];
    const slow = await registry.callAsParent(CHAT, "echo", "slow", { steps: 3 }, {
      onProgress: (update) => progress.push(update.message ?? ""),
    });
    expect(slow.content).toEqual([{ type: "text", text: "finished 3 steps" }]);
    expect(progress).toEqual(["step 1", "step 2", "step 3"]);
  }, 30_000);

  it("replaces changed versions explicitly without repeat approval and restarts lazily only while unchanged", async () => {
    const { cwd, server, registry, approve } = setup();
    const command = ["node", server];
    await registry.start(CHAT, { name: "echo", command, cwd }, approve);

    appendFileSync(server, "// v2\n");
    expect(registry.list(CHAT)[0]?.changedSinceStart).toBe(true);
    await expect(registry.start(CHAT, { name: "echo", command, cwd }, approve)).rejects.toThrow(
      /different definition.*on_change/s,
    );
    const replaced = await registry.start(CHAT, { name: "echo", command, cwd, onChange: "replace" }, approve);
    expect(approve).toHaveBeenCalledTimes(1);
    const pid = Number(structured(await registry.callAsParent(CHAT, "echo", "whoami", {})).server_pid);

    // A crash (or a core restart) is recovered on next use without asking again.
    process.kill(-pid, "SIGKILL");
    await vi.waitFor(() => expect(registry.list(CHAT)[0]?.status).toBe("exited"));
    const recovered = structured(await registry.callAsParent(CHAT, "echo", "whoami", {}));
    expect(recovered.server_pid).not.toBe(pid);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(replaced.hash).toBe(registry.list(CHAT)[0]?.hash);

    // A changed version is never started implicitly, but an explicit restart does not ask again.
    appendFileSync(server, "// v3\n");
    process.kill(-Number(recovered.server_pid), "SIGKILL");
    await vi.waitFor(() => expect(registry.list(CHAT)[0]?.status).toBe("exited"));
    await expect(registry.ensureRunning(CHAT, "echo")).rejects.toThrow(/changed since it was started/);
    const restarted = await registry.restart(CHAT, "echo");
    expect(restarted.status).toBe("running");
    expect(approve).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("fails fast with the server log when startup fails, and starts nothing when declined", async () => {
    const { cwd, server, registry, approve } = setup();
    await expect(
      registry.start(
        CHAT,
        { name: "broken", command: ["env", "TEMPORARY_TOOL_FIXTURE_FAIL=1", "node", server], cwd },
        approve,
      ),
    ).rejects.toThrow(/exited during startup[\s\S]*fixture configured to fail/);
    expect(registry.list(CHAT).find((item) => item.name === "broken")?.status).toBe("stopped");

    const decline = vi.fn<TemporaryToolApprover>(async () => false);
    await expect(registry.start(CHAT, { name: "echo", command: ["node", server], cwd }, decline)).rejects.toThrow(
      /declined/,
    );
    expect(registry.list(CHAT).map((item) => item.name)).not.toContain("echo");
  }, 30_000);

  it("keeps registrations across a core restart, stops servers on close, and forgets deleted chats", async () => {
    const { cwd, server, registry, registryDir, approve } = setup();
    await registry.start(CHAT, { name: "echo", command: ["node", server], cwd }, approve);
    const pid = Number(structured(await registry.callAsParent(CHAT, "echo", "whoami", {})).server_pid);
    await registry.close();
    expect(pidAlive(pid)).toBe(false);

    const restarted = new TemporaryToolsRegistry(registryDir);
    cleanups.push(() => restarted.close());
    expect(restarted.list(CHAT)).toMatchObject([{ name: "echo", status: "stopped" }]);
    const after = structured(await restarted.callAsParent(CHAT, "echo", "whoami", {}));
    expect(after.caller_id).toBe("parent");
    expect(approve).toHaveBeenCalledTimes(1);

    await restarted.stop(CHAT, "echo");
    expect(restarted.list(CHAT)).toEqual([]);
    await restarted.start(CHAT, { name: "echo", command: ["node", server], cwd }, approve);
    expect(approve).toHaveBeenCalledTimes(2);
    await restarted.removeChat(CHAT);
    expect(restarted.list(CHAT)).toEqual([]);
  }, 30_000);

  it("stops idle servers and restarts the same explicitly started version transparently on next use", async () => {
    const root = mkdtempSync(join(tmpdir(), "promi-temporary-tools-idle-"));
    const server = join(root, "server.mjs");
    writeFileSync(server, `import ${JSON.stringify(pathToFileURL(FIXTURE).href)};\n`);
    const registry = new TemporaryToolsRegistry(join(root, "registry"), { idleStopMs: 150, idleCheckMs: 25 });
    cleanups.push(async () => {
      await registry.close();
      rmSync(root, { recursive: true, force: true });
    });
    const approve = vi.fn<TemporaryToolApprover>(async () => true);
    await registry.start(CHAT, { name: "echo", command: ["node", server], cwd: root }, approve);
    const first = Number(structured(await registry.callAsParent(CHAT, "echo", "whoami", {})).server_pid);

    // A call that is still running keeps the server alive past the idle window.
    await registry.callAsParent(CHAT, "echo", "slow", { steps: 10 });
    expect(registry.list(CHAT)[0]?.status).toBe("running");

    await vi.waitFor(() => expect(registry.list(CHAT)[0]?.status).toBe("stopped"), { timeout: 5_000 });
    await vi.waitFor(() => expect(pidAlive(first)).toBe(false));
    expect(registry.list(CHAT)).toMatchObject([{ name: "echo", status: "stopped" }]);

    const second = structured(await registry.callAsParent(CHAT, "echo", "whoami", {}));
    expect(second.server_pid).not.toBe(first);
    expect(approve).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("pins local command files and their script lockfiles", () => {
    const { root, server } = setup();
    writeFileSync(`${server}.lock`, "lock\n");
    const first = fingerprintCommand(["uv", "run", "--script", "server.mjs"], root);
    expect(first.pinnedFiles).toEqual([server, `${server}.lock`]);
    appendFileSync(`${server}.lock`, "changed\n");
    expect(fingerprintCommand(["uv", "run", "--script", "server.mjs"], root).hash).not.toBe(first.hash);
  });
});
