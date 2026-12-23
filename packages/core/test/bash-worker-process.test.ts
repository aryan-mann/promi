import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BashSupervisor } from "../src/core/bash/supervisor.js";
import type { BashWorkerRunMessage } from "../src/core/bash/protocol.js";

const workerEntry = fileURLToPath(new URL("./fixtures/bash-worker-entry.mjs", import.meta.url));
const command = "(trap '' TERM; printf '%s\\n' \"$BASHPID\"; while :; do /bin/sleep 1; done) & wait";
function run(cwd: string, command: string, timeout?: number): BashWorkerRunMessage {
  return { type: "run", invocationId: "test-command", spawn: { cwd, command, env: {} },
    ...(timeout === undefined ? {} : { timeout }) };
}

async function running(pid: number) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    // A killed descendant may remain as a zombie in a container whose PID 1
    // doesn't reap promptly. It cannot execute or keep output pipes alive.
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

it.skipIf(process.platform !== "linux").each(["abort", "timeout"] as const)(
  "stops a TERM-ignoring Bash grandchild on %s and joins before rejecting", async (mode) => {
    const supervisor = new BashSupervisor({ workerEntry });
    const controller = new AbortController();
    let output = "";
    try {
      const request = run(tmpdir(), command, mode === "timeout" ? 1 : undefined);
      const execution = supervisor.execute("test-chat", request, {
        signal: controller.signal,
        onData(data) {
          output += data.toString();
          if (mode === "abort" && /^\d+\n$/u.test(output)) controller.abort();
        },
      });
      await expect(execution).rejects.toThrow(mode === "abort" ? "aborted" : "timed out");
      expect(output).toMatch(/^\d+\n$/u);
      await expect.poll(() => running(Number(output.trim()))).toBe(false);
    } finally { await supervisor.close(); }
  },
);

it.skipIf(process.platform !== "linux")("a detached worker cleans up its own group when the IPC owner disappears", async () => {
  const worker = spawn(process.execPath, [workerEntry], {
    cwd: tmpdir(), detached: true, env: { ...process.env, PROMI_BASH_WORKER: "1" },
    stdio: ["ignore", "ignore", "ignore", "ipc", "pipe"],
  });
  const exited = once(worker, "exit", { signal: AbortSignal.timeout(3_000) });
  void exited.catch(() => {});
  let output = "";
  const pipe = worker.stdio[4];
  if (!pipe || !("end" in pipe)) throw new Error("Missing test credential pipe");
  pipe.end(JSON.stringify({ routes: [] }));
  worker.on("message", (event: unknown) => {
    if (event && typeof event === "object" && "dataBase64" in event && typeof event.dataBase64 === "string") {
      output += Buffer.from(event.dataBase64, "base64").toString();
    }
  });
  worker.send(run(tmpdir(), command));
  try {
    await expect.poll(() => output).toMatch(/^\d+\n$/u);
  } finally {
    if (worker.connected) worker.disconnect();
    try { await exited; }
    catch (error) {
      try { if (worker.pid) process.kill(-worker.pid, "SIGKILL"); } catch { /* already stopped */ }
      throw error;
    }
  }
  await expect.poll(() => running(Number(output.trim()))).toBe(false);
});

it.skipIf(process.platform === "win32")("starts the worker in the chat directory before setup and fails closed for a missing directory", async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "promi-bash-cwd-")));
  const supervisor = new BashSupervisor({ workerEntry });
  let output = "";
  try {
    const request = { ...run(cwd, "pwd"), sandbox: {
      network: { allowedDomains: [], deniedDomains: [] },
      filesystem: { allowRead: [cwd], allowWrite: [cwd], denyRead: [], denyWrite: [] },
    } };
    await expect(supervisor.execute("test-chat", request, {
      onData: data => { output += data.toString(); },
    })).resolves.toEqual({ exitCode: 0 });
    expect(output.trim()).toBe(cwd);
    await expect(supervisor.execute("test-chat", run(join(cwd, "missing"), "pwd"), { onData() {} }))
      .rejects.toThrow("could not start in the chat's working directory");
  } finally { await supervisor.close(); await rm(cwd, { recursive: true, force: true }); }
});
