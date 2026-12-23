import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { BashSupervisor } from "../src/core/bash/supervisor.js";
import { runBashWorker } from "../src/core/bash/worker.js";
import { describe, expect, it } from "vitest";
import { runUntilBash, untilObservation } from "../src/core/scheduling/until-bash.js";

describe("scheduled observation Bash", () => {
  const path = (value: string) => `/trusted/${value}`;
  it("constructs bounded read-only argv and only permits a literal HTTPS GET to an approved host", () => {
    expect(untilObservation("grep -Fq 'fixed text' pending.txt", path, []).command)
      .toBe("'/usr/bin/grep' '-Fq' '--' 'fixed text' '/trusted/pending.txt'");
    expect(untilObservation("git status", path, []).command).toContain("'--no-optional-locks'");
    expect(untilObservation("curl https://status.example.com/check", path, ["status.example.com"]))
      .toMatchObject({ host: "status.example.com", command: expect.stringContaining("'=https'") });
    expect(() => untilObservation("curl https://status.example.com/check", path, [])).toThrow();
  });

  it.skipIf(!SandboxManager.isSupportedPlatform())("runs a literal local observation under the real sandbox", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "promi-until-bash-")));
    const supervisor = new BashSupervisor({ inProcessRunner: runBashWorker });
    try {
      const flag = join(root, "flag");
      await writeFile(flag, "ready");
      const options = {
        supervisor, chat: "scratch", cwd: root, readRoots: [root],
        signal: new AbortController().signal, redact: (text: string) => text,
      };
      const path = (value: string) => join(root, value);
      await expect(runUntilBash({ ...options, observation: untilObservation("grep -Fq ready flag", path, []) }))
        .resolves.toEqual({ output: "", exitCode: 0 });
    } finally { await supervisor.close(); await rm(root, { recursive: true, force: true }); }
  }, 15_000);

  it.each(["touch file", "git status --porcelain=v2", "git log | sh", "curl -X POST https://status.example.com",
    "curl https://127.0.0.1", "test -f $(echo file)", "grep -Fq x file > out", "ls `pwd`", "ls /tmp &"])
  ("refuses a command outside the observation grammar: %s", command => {
    expect(() => untilObservation(command, path, ["status.example.com", "127.0.0.1"])).toThrow();
  });
});
