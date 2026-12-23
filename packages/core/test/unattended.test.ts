import { describe, expect, it, vi } from "vitest";
import type { ToolPolicyRule } from "@promi/protocol";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { credentialLiteralVariants, redactCredentialLiterals, unattendedOutputConsumer, isUnattended, runUnattended } from "../src/core/security/unattended.js";

describe("unattended check scope", () => {
  it("denies dialogs immediately without removing a concurrent human's approval authority", async () => {
    const broker = new InteractionBroker();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const check = runUnattended(async () => {
      expect(isUnattended()).toBe(true);
      await pending;
      await expect(broker.request({ kind: "confirm", sessionId: "chat", title: "Should not appear" })).rejects.toThrow("unattended");
    });
    expect(isUnattended()).toBe(false);
    const human = broker.request({ kind: "confirm", sessionId: "chat", title: "Human request" });
    expect(broker.snapshot()).toHaveLength(1);
    release();
    await check;
    expect(broker.snapshot()).toHaveLength(1);
    broker.cancelSession("chat");
    await expect(human).resolves.toEqual({ status: "cancelled" });
    broker.close();
  });



  it("redacts escaped credentials in source, JSON values and JSON-containing notes", () => {
    const secret = 'token"quoted\nnext\\tail';
    expect(credentialLiteralVariants([secret]).some((literal) => `const token = ${JSON.stringify(secret)};`.includes(literal))).toBe(true);
    expect(redactCredentialLiterals(secret, [secret])).toBe("[redacted]");
    const json = JSON.stringify({ done: true, evidence: secret, note: JSON.stringify({ token: secret }) });
    const safe = JSON.parse(redactCredentialLiterals(json, [secret]),
      (_key, value: unknown) => typeof value === "string" ? redactCredentialLiterals(value, [secret]) : value);
    expect(safe).toEqual({ done: true, evidence: "[redacted]", note: '{"token":"[redacted]"}' });
    expect(redactCredentialLiterals("credential-prefix-suffix", ["credential-prefix", "credential-prefix-suffix", ""])).toBe("[redacted]");
  });

  it("applies output consumption only to the check's asynchronous scope", async () => {
    const counts: number[] = [];
    const consume = await runUnattended(async () => {
      await Promise.resolve();
      const consume = unattendedOutputConsumer();
      consume?.(12, 0);
      return consume;
    }, { consumeOutput: (bytes) => counts.push(bytes) });
    expect(unattendedOutputConsumer()).toBeUndefined();
    // Simulate a queued worker starting from another operation's event callback.
    consume?.(99, 0);
    expect(counts).toEqual([12, 99]);
  });
});
