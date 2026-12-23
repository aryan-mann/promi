import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Plain ESM is shared by the Node launcher, packaged CLI, and Electron main.
// Actual shared launcher authentication API has adjacent declarations.
import * as auth from "../../scripts/password-auth.mjs";

const {
  PasswordGate, consumePasswordVerifier, createBrowserPasswordMiddleware, preparePasswordVerifier,
  sessionCookie, setSessionCookie,
} = auth;
const roots: string[] = [];
const password = "a-strong-example-passphrase";

function profile() {
  const root = mkdtempSync(join(tmpdir(), "promi-password-test-"));
  roots.push(root);
  return { PROMI_PROFILE_HOME: root, PROMI_PASSWORD: password };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("password-protected launches", () => {
  it("persists only a private salted verifier and preserves it across unattended restarts", () => {
    const env = profile();
    const first = consumePasswordVerifier(env);
    expect(env.PROMI_PASSWORD).toBeUndefined();
    const path = join(env.PROMI_PROFILE_HOME, "password-verifier.json");
    const file = readFileSync(path, "utf8");
    expect(file).not.toContain(password);
    expect(statSync(path).mode & 0o077).toBe(0);
    expect(first).toEqual(preparePasswordVerifier(env));
    expect(new PasswordGate(first).authenticate(password)).toBeTypeOf("string");
  });

  it("rotating a password replaces the verifier and invalidates sessions", () => {
    const env = profile();
    const first = new PasswordGate(preparePasswordVerifier(env));
    const token = first.authenticate(password);
    expect(first.authorized(token)).toBe(true);
    env.PROMI_PASSWORD = "different-strong-password";
    const rotated = new PasswordGate(preparePasswordVerifier(env));
    expect(rotated.authorized(token)).toBe(false);
    expect(rotated.authenticate(password)).toBeUndefined();
    expect(rotated.authenticate(env.PROMI_PASSWORD)).toBeTypeOf("string");
  });

  it("never starts a browser surface without a verifier, and lets a terminal choose one", async () => {
    const { PROMI_PROFILE_HOME } = profile();
    const output = { text: "", write(value: string) { this.text += value; } };
    await expect(auth.requirePasswordVerifier({ PROMI_PROFILE_HOME }, { input: { isTTY: false }, output }))
      .rejects.toThrow("Promi needs a password before it can be opened in a browser");

    const typed = ["abc\r", `${password}\r`, "mismatched-password\r", `${password}\r`, `${password}\r`];
    const input = Object.assign(new EventEmitter(), {
      isTTY: true, isRaw: false,
      setRawMode(raw: boolean) { this.isRaw = raw; },
      setEncoding() {}, pause() {},
      resume() { queueMicrotask(() => input.emit("data", typed.shift())); },
    });
    const verifier = await auth.requirePasswordVerifier({ PROMI_PROFILE_HOME }, { input, output });
    expect(output.text).toContain("at least 4 characters");
    expect(output.text).toContain("The passwords did not match.");
    expect(output.text).not.toContain(password);
    expect(input.isRaw).toBe(false);
    expect(new PasswordGate(verifier).authenticate(password)).toBeTypeOf("string");
    // The saved verifier now satisfies unattended launches without prompting.
    expect(await auth.requirePasswordVerifier({ PROMI_PROFILE_HOME }, { input: { isTTY: false }, output })).toEqual(verifier);
  });

  it("replaces a saved password from a terminal so the old one stops working", async () => {
    const env = profile();
    const { PROMI_PROFILE_HOME } = env;
    expect(auth.hasPasswordVerifier({ PROMI_PROFILE_HOME })).toBe(false);
    preparePasswordVerifier(env);
    expect(auth.hasPasswordVerifier({ PROMI_PROFILE_HOME })).toBe(true);
    const output = { text: "", write(value: string) { this.text += value; } };
    await expect(auth.replacePasswordVerifier({ PROMI_PROFILE_HOME }, { input: { isTTY: false }, output }))
      .rejects.toThrow("needs a terminal");

    const replacement = "a-different-passphrase";
    const typed = [`${replacement}\r`, `${replacement}\r`];
    const input = Object.assign(new EventEmitter(), {
      isTTY: true, isRaw: false,
      setRawMode(raw: boolean) { this.isRaw = raw; },
      setEncoding() {}, pause() {},
      resume() { queueMicrotask(() => input.emit("data", typed.shift())); },
    });
    const verifier = await auth.replacePasswordVerifier({ PROMI_PROFILE_HOME }, { input, output });
    expect(output.text).toContain("New password saved.");
    expect(output.text).not.toContain(replacement);
    const gate = new PasswordGate(verifier);
    expect(gate.authenticate(replacement)).toBeTypeOf("string");
    expect(gate.authenticate(env.PROMI_PASSWORD)).toBeUndefined();
    expect(await auth.requirePasswordVerifier({ PROMI_PROFILE_HOME }, { input: { isTTY: false }, output })).toEqual(verifier);
  });

  it("opens without a password only on explicit PROMI_NO_PASS, keeping a saved verifier", async () => {
    const env = profile();
    const saved = preparePasswordVerifier(env);
    const output = { text: "", write(value: string) { this.text += value; } };
    const launch = { PROMI_PROFILE_HOME: env.PROMI_PROFILE_HOME, PROMI_NO_PASS: "1", PROMI_PASSWORD: "ignored" };
    const verifier = await auth.requirePasswordVerifier(launch, { input: { isTTY: false }, output });
    expect(verifier).toBeUndefined();
    expect(new PasswordGate(verifier).enabled).toBe(false);
    expect(launch).not.toHaveProperty("PROMI_PASSWORD");
    expect(output.text).toContain("without a password");
    expect(await auth.requirePasswordVerifier({ PROMI_PROFILE_HOME: env.PROMI_PROFILE_HOME }, { input: { isTTY: false }, output }))
      .toEqual(saved);
  });

  it("fails closed on corrupt or public verifier files and rejects weak input", () => {
    const env = profile();
    const path = join(env.PROMI_PROFILE_HOME, "password-verifier.json");
    expect(() => preparePasswordVerifier({ ...env, PROMI_PASSWORD: "abc" })).toThrow();
    writeFileSync(path, "not JSON", { mode: 0o600 });
    expect(() => preparePasswordVerifier(env)).toThrow();
  });

  it("guards browser bootstrap, debugger, core HTTP and login by an origin-checked cookie", () => {
    const gate = new PasswordGate(preparePasswordVerifier(profile()));
    const middleware = createBrowserPasswordMiddleware(gate, { secure: true, origin: () => "https://owner.ts.net:1337" });
    function request(path: string, options: { password?: string; origin?: string; cookie?: string } = {}) {
      const incoming = Object.assign(new EventEmitter(), {
        url: path,
        method: options.password === undefined ? "GET" : "POST",
        headers: {
          origin: options.origin,
          cookie: options.cookie,
          "content-type": "application/json",
        },
        socket: { remoteAddress: "100.101.1.2" },
      });
      const reply = {
        status: 0, headers: {} as Record<string, string>, body: "", next: false,
        writeHead(status: number, headers: Record<string, string>) { this.status = status; this.headers = headers; },
        end(body?: string) { this.body = body ?? ""; },
      };
      middleware(incoming, reply, () => { reply.next = true; });
      if (options.password !== undefined) {
        incoming.emit("data", Buffer.from(JSON.stringify({ password: options.password })));
        incoming.emit("end");
      }
      return reply;
    }
    for (const path of ["/__promi/connection", "/app/state/chats", "/pi", "/debug?chat=x"]) {
      expect(request(path).status).toBe(401);
    }
    expect(request("/__promi/login", { password, origin: "https://other.ts.net:1337" }).status).toBe(403);
    // Retired webhook capability paths no longer bypass the login.
    expect(request(`/app/automations/webhooks/${"a".repeat(43)}`).status).toBe(401);
    const login = request("/__promi/login", { password, origin: "https://owner.ts.net:1337" });
    expect(login.status).toBe(204);
    expect(request("/__promi/connection", { cookie: login.headers["Set-Cookie"] }).next).toBe(true);
    expect(request("/app/state/chats", { cookie: login.headers["Set-Cookie"] }).next).toBe(true);
    expect(request("/debug?chat=x", { cookie: login.headers["Set-Cookie"] }).next).toBe(true);
  });

  it("requires an opaque cookie session and rate-limits guesses", () => {
    const env = profile();
    const gate = new PasswordGate(preparePasswordVerifier(env));
    for (let attempt = 0; attempt < 5; attempt++) expect(gate.authenticate("wrong", "device-a")).toBeUndefined();
    expect(gate.authenticate(password, "device-a")).toBeUndefined();
    const token = gate.authenticate(password, "device-b");
    expect(gate.authorized(token)).toBe(true);
    expect(gate.authorized("invalid")).toBe(false);
    if (typeof token !== "string") throw new Error("Actual successful login must return an opaque session token");
    const header = setSessionCookie(token, true, "https://owner.ts.net:1337");
    expect(header).toContain("HttpOnly; SameSite=Lax; Secure");
    expect(header).not.toContain(password);
    expect(sessionCookie({ headers: { cookie: header } }, true, "https://owner.ts.net:1337")).toBe(token);
    expect(sessionCookie({ headers: { cookie: header } }, true, "https://owner.ts.net:56667")).toBeUndefined();
    expect(sessionCookie({ headers: { cookie: header } }, false, "http://127.0.0.1:1337")).toBeUndefined();
  });
});
