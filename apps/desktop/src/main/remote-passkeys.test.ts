import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { remotePasswordGate } from "../../scripts/password-auth.mjs";
import { PasskeyLogin } from "../../scripts/remote-passkeys.mjs";

const roots: string[] = [];
const origin = "https://mac.example.ts.net:1337";
function profile() {
  const root = mkdtempSync(join(tmpdir(), "promi-passkeys-"));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("Promi remote passkeys", () => {
  it("requires a one-use local code, produces user-verified enrollment options and never logs in on a code alone", async () => {
    const root = profile();
    const access = new PasskeyLogin(root);
    const password = randomUUID();
    const gate = remotePasswordGate(password);
    access.activate(gate, "owner@example.org", false);
    const register = (secret: string) => access.exchange(origin, { action: "register", secret }, "local");
    expect(await access.exchange(origin, { action: "status" }, "local")).toEqual({ pairing: true, registered: false, password: false });
    await expect(register(password)).rejects.toThrow();
    const { code } = access.pair();
    const result = await register(code);
    expect(result.session).toBeUndefined();
    expect(result.options).toMatchObject({ rp: { id: "mac.example.ts.net" },
      authenticatorSelection: { userVerification: "required", residentKey: "required" } });
    expect(gate.authorized(code)).toBe(false);
    await expect(register(code)).rejects.toThrow();
    await expect(access.exchange(origin, { action: "finish", id: result.id }, "local")).rejects.toThrow();
    expect(readdirSync(root)).toEqual([]);
  });

  it("rejects superseded codes, too many guesses, insecure origins and credentials after shutdown", async () => {
    const access = new PasskeyLogin(profile());
    access.activate(remotePasswordGate(randomUUID()), "owner@example.org", false);
    const register = (secret: string, address = origin) => access.exchange(address, { action: "register", secret }, "local");
    const old = access.pair();
    const current = access.pair();
    await expect(register(old.code)).rejects.toThrow();
    for (let n = 0; n < 5; n++) await expect(register("wrong")).rejects.toThrow();
    await expect(register(current.code)).rejects.toThrow();
    const next = access.pair();
    await expect(register(next.code, "http://localhost")).rejects.toThrow();
    access.stop();
    await expect(register(next.code)).rejects.toThrow();
    expect(() => access.pair()).toThrow();
  });

  it("binds a browser launch to the configured HTTPS origin and consumes it once without issuing a login", async () => {
    const access = new PasskeyLogin(profile());
    access.activate(remotePasswordGate(randomUUID()), "owner@example.org", false);
    const open = () => {
      const url = new URL(access.openEnrollment(origin));
      expect(url.origin).toBe(origin);
      expect(url.search).toBe("");
      return new URLSearchParams(url.hash.slice(1)).get("promi-create-passkey");
    };
    const use = (launch: string | null, host = origin) => access.exchange(host, { action: "register", launch }, "local");
    expect(() => access.openEnrollment("http://localhost")).toThrow();
    const first = open();
    const second = open();
    await expect(use(first)).rejects.toThrow();
    await expect(use(second, "https://mac.example.ts.net:4430")).rejects.toThrow();
    const result = await use(second);
    expect(result.options).toMatchObject({ rp: { id: "mac.example.ts.net" } });
    expect(result.session).toBeUndefined();
    await expect(use(second)).rejects.toThrow();
    const cancelled = open();
    access.cancelEnrollment();
    await expect(use(cancelled)).rejects.toThrow();
    const closed = open();
    access.stop();
    await expect(use(closed)).rejects.toThrow();
  });

  it("requires the CLI server password to authorize enrollment", async () => {
    const password = randomUUID();
    const gate = remotePasswordGate(password);
    const access = new PasskeyLogin(profile(), gate);
    await expect(access.exchange(origin, { action: "register", secret: randomUUID() }, "local")).rejects.toThrow();
    const request = await access.exchange(origin, { action: "register", secret: password }, "local");
    expect(request.options).toMatchObject({ challenge: expect.any(String) });
    expect(request.session).toBeUndefined();
    expect(gate.authorized(request.id)).toBe(false);
  });
});
