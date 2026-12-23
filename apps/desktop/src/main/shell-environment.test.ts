import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  mergeServiceEnvironment,
  readLoginShellEnvironment,
  shellEnvironmentTimeoutMs,
} from "../../scripts/shell-environment.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A stand-in login shell: runs its rc lines, then the `-c` command, like `zsh -l -i -c`. */
function fakeShell(rc: string): string {
  const root = mkdtempSync(join(tmpdir(), "promi-shell-env-"));
  roots.push(root);
  const path = join(root, "shell");
  writeFileSync(path, `#!/bin/sh
[ "$1 $2 $3" = "-l -i -c" ] || exit 64
${rc}
exec /bin/sh -c "$4"
`);
  chmodSync(path, 0o755);
  return path;
}

const minimal = { PATH: "/usr/bin:/bin", HOME: "/home/someone" };

describe("login shell environment for the background service", () => {
  it("captures what the user's startup files export, despite rc output", async () => {
    const shell = fakeShell(`
echo "Welcome back!"
export PATH="/opt/toolchain/bin:$PATH"
export EXAMPLE_API_KEY='with spaces and "quotes"'
`);
    const result = await readLoginShellEnvironment({ env: minimal, shell, timeoutMs: 10_000 });

    expect(result.state).toBe("loaded");
    if (result.state !== "loaded") return;
    expect(result.environment.PATH).toBe("/opt/toolchain/bin:/usr/bin:/bin");
    expect(result.environment.EXAMPLE_API_KEY).toBe('with spaces and "quotes"');
  });

  it("puts the service's own variables on top and drops shell bookkeeping", () => {
    expect(mergeServiceEnvironment(
      { PATH: "/from/shell", NVM_DIR: "/nvm", PWD: "/somewhere", OLDPWD: "/", SHLVL: "2", _: "/usr/bin/env" },
      { PATH: "/from/service", PROMI_PORT: "4100", UNSET: undefined },
    )).toEqual({ PATH: "/from/service", NVM_DIR: "/nvm", PROMI_PORT: "4100" });
  });

  it("gives up on a startup file that hangs and stops everything it started", async () => {
    const shell = fakeShell("sleep 30 & wait");
    const started = Date.now();
    const result = await readLoginShellEnvironment({ env: minimal, shell, timeoutMs: 300 });

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result).toEqual({ state: "unavailable", shell, reason: `${shell} did not finish within 0.3 seconds` });
  });

  it("reports a failing or missing shell without exposing anything it printed", async () => {
    const failing = fakeShell('echo "SECRET=leaked"; exit 3');
    expect(await readLoginShellEnvironment({ env: minimal, shell: failing, timeoutMs: 10_000 })).toEqual({
      state: "unavailable",
      shell: failing,
      reason: `${failing} exited with status 3 without printing its environment`,
    });
    const missing = join(tmpdir(), "promi-no-such-shell");
    const result = await readLoginShellEnvironment({ env: minimal, shell: missing, timeoutMs: 10_000 });
    expect(result).toMatchObject({ state: "unavailable", reason: expect.stringContaining(missing) });
  });

  it("reads the timeout in seconds, where 0 turns loading off", async () => {
    expect(shellEnvironmentTimeoutMs({})).toBe(30_000);
    expect(shellEnvironmentTimeoutMs({ PROMI_SHELL_ENV_TIMEOUT: "5" })).toBe(5_000);
    expect(shellEnvironmentTimeoutMs({ PROMI_SHELL_ENV_TIMEOUT: "not a number" })).toBe(30_000);
    expect(shellEnvironmentTimeoutMs({ PROMI_SHELL_ENV_TIMEOUT: "0" })).toBe(0);
    expect(await readLoginShellEnvironment({ env: { PROMI_SHELL_ENV_TIMEOUT: "0" } })).toEqual({
      state: "skipped",
      reason: "PROMI_SHELL_ENV_TIMEOUT is 0",
    });
  });
});
