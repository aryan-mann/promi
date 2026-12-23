import { SandboxRuntimeConfigSchema } from "@anthropic-ai/sandbox-runtime";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { bashWorkerMessageSchema } from "../src/core/bash/protocol.js";

function request(entry: unknown) {
  return {
    type: "run",
    invocationId: "sandbox-config",
    spawn: { command: "pwd", cwd: "/tmp", env: {} },
    sandbox: {
      network: { allowedDomains: [], deniedDomains: [] },
      filesystem: { denyRead: [], allowWrite: [entry], denyWrite: [] },
    },
  };
}

describe("sandbox configuration at the Bash worker boundary", () => {
  it("uses Zod 4 and preserves the literal marker on paths containing glob characters", () => {
    // Installing Zod 4 alone still lets upstream load its v3 compatibility parser.
    expect(SandboxRuntimeConfigSchema).toBeInstanceOf(z.ZodType);
    const entry = { path: "/tmp/[project]", literal: true };
    expect(bashWorkerMessageSchema.parse(request(entry))).toMatchObject({
      sandbox: { filesystem: { allowWrite: [entry] } },
    });
  });

  it.each([
    { path: "/tmp" },
    { path: "/tmp", literal: false },
    { path: "/tmp", literal: true, extra: true },
  ])("rejects malformed literal entries %j", (entry) => {
    const result = bashWorkerMessageSchema.safeParse(request(entry));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(["sandbox"]);
  });
});
