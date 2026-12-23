import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { createLocalBashOperations } from "../src/core/bash/local.js";

it("streams real output, retains nonzero status and never inherits ambient environment", async () => {
  process.env.PROMI_NATIVE_EXEC_CANARY = "HOST_ONLY_CANARY";
  const chunks: Buffer[] = [];
  try {
    const result = await createLocalBashOperations().exec("printf 'out:%s' \"${PROMI_NATIVE_EXEC_CANARY-unset}\"; printf 'err' >&2; exit 7", tmpdir(), { onData: bytes => chunks.push(bytes) });
    expect(Buffer.concat(chunks).toString()).toContain("out:unset");
    expect(Buffer.concat(chunks).toString()).toContain("err");
    expect(Buffer.concat(chunks).toString()).not.toContain("HOST_ONLY_CANARY");
    expect(result).toEqual({ exitCode: 7 });
  } finally { delete process.env.PROMI_NATIVE_EXEC_CANARY; }
});

it("abort kills and joins the actual detached process group", async () => {
  const controller = new AbortController();
  let output = "";
  const result = createLocalBashOperations().exec("printf '%s\\n' \"$$\"; while :; do :; done", tmpdir(), {
    signal: controller.signal,
    onData(bytes) { output += bytes.toString(); if (/^\d+\n/u.test(output)) controller.abort(); },
  });
  await expect(result).rejects.toThrow("Bash command aborted");
  const pid = Number(output.trim());
  expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
  expect(() => process.kill(-pid, 0)).toThrow(/ESRCH/u);
});

it("finite timeout kills and joins instead of returning successful output", async () => {
  await expect(createLocalBashOperations().exec("while :; do :; done", tmpdir(), { timeout: 0.025, onData() {} })).rejects.toThrow("Bash command timed out");
});
