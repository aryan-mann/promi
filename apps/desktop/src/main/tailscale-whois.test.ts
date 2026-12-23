import { describe, expect, it } from "vitest";
import { createTailscaleWhoisCache, runTailscaleCommand } from "../../scripts/tailscale-whois.mjs";

const address = "100.64.0.7";
const identity = { Node: { Name: "laptop" }, UserProfile: { ID: 7 } };

describe("Tailscale whois cache", () => {
  it("re-queries immediately after a missing identity or failed lookup", async () => {
    const results: Array<typeof identity | undefined | Error> = [undefined, new Error("daemon restarting"), identity];
    let calls = 0;
    const read = createTailscaleWhoisCache({ lookup: async () => {
      const next = results[calls++];
      if (next instanceof Error) throw next;
      return next;
    } });
    await expect(read(address)).resolves.toBeUndefined();
    await expect(read(address)).rejects.toThrow("daemon restarting");
    await expect(read(address)).resolves.toEqual(identity);
    expect(calls).toBe(3);
  });

  it("shares one in-flight lookup and reuses a positive identity only until its TTL expires", async () => {
    let now = 0;
    let calls = 0;
    const read = createTailscaleWhoisCache({ ttlMs: 1000, now: () => now, lookup: async () => { calls++; return identity; } });
    await Promise.all([read(address), read(address)]);
    expect(calls).toBe(1);
    now = 999;
    await read(address);
    expect(calls).toBe(1);
    now = 1500;
    await read(address);
    expect(calls).toBe(2);
  });
});

describe("Tailscale command runner", () => {
  it("kills and rejects a command that does not finish before its timeout", async () => {
    const started = Date.now();
    await expect(runTailscaleCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 100 }))
      .rejects.toThrow("did not finish within");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("resolves a non-zero exit with its output instead of rejecting", async () => {
    await expect(runTailscaleCommand(process.execPath, ["-e", "process.stdout.write('out'); process.exit(3)"]))
      .resolves.toMatchObject({ exitCode: 3, stdout: "out" });
  });
});
