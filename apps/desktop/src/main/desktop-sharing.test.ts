import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { desktopSharingCommandSchema } from "@promi/protocol";
import { remotePasswordGate } from "../../scripts/password-auth.mjs";
import { inspectServeRoute, serveOrigin } from "../../scripts/tailscale-serve.mjs";

describe("desktop remote access", () => {
  const dns = "mac.example.ts.net";
  const origin = serveOrigin(dns, 1337);
  it("uses the chosen port and canonical HTTPS origins", () => {
    expect(origin).toBe("https://mac.example.ts.net:1337");
    expect(serveOrigin(dns, 443)).toBe("https://mac.example.ts.net");
    for (const port of [0, 1.5, 65536]) expect(() => serveOrigin(dns, port)).toThrow();
    expect(() => serveOrigin(dns + "/path", 1337)).toThrow();
  });

  it("isolates the selected route from other ports and refuses Funnel or a conflicting hostname", () => {
    const route = { Handlers: { "/": { Proxy: "http://127.0.0.1:61234" } } };
    const config = { TCP: { 1337: { HTTPS: true } }, Web: { [dns + ":1337"]: route } };
    expect(inspectServeRoute(config, origin)).toBe(route.Handlers["/"].Proxy);
    expect(inspectServeRoute(config, serveOrigin(dns, 443))).toBeNull();
    expect(() => inspectServeRoute(config, serveOrigin("other.example.ts.net", 1337))).toThrow();
    expect(() => inspectServeRoute({ ...config, AllowFunnel: { [dns + ":1337"]: true } }, origin)).toThrow();
  });

  it("defaults to passkeys, validates optional passwords and rejects caller-supplied identities", () => {
    const password = randomUUID();
    const command = { action: "enable", revision: randomUUID(), httpsPort: 1337, password };
    expect(desktopSharingCommandSchema.safeParse(command).success).toBe(true);
    expect(desktopSharingCommandSchema.safeParse({ action: "enable", revision: command.revision, httpsPort: 1337 }).success).toBe(true);
    for (const extra of [{ allowedLogin: "other@example.org" }, { password: "short" }, { httpsPort: 65536 }]) {
      expect(desktopSharingCommandSchema.safeParse({ ...command, ...extra }).success).toBe(false);
    }
    const gate = remotePasswordGate(password);
    expect(gate.authenticate(randomUUID())).toBeUndefined();
    const session = gate.authenticate(password);
    expect(gate.authorized(session)).toBe(true);
    expect(remotePasswordGate(password).authorized(session)).toBe(false);
  });
});
