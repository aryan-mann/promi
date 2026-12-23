import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CredentialVault, type VaultCodec } from "../src/core/vault/store.js";
import { VaultStreamingHttp, type StreamingCredentialPolicy } from "../src/core/vault/streaming-http.js";

// Explicit lifecycle-only codec double. These tests make NO encryption claim.
class LifecycleCodec implements VaultCodec {
  async generateIdentity() { return randomUUID(); }
  async sealWithIdentity(identity: string, text: string) { return JSON.stringify([identity, text]); }
  async openWithIdentity(identity: string, capsule: string) {
    const [owner, text] = JSON.parse(capsule) as [string, string];
    if (owner !== identity) throw new Error("fixture mismatch");
    return text;
  }
  async sealWithPassword(password: string, text: string) { return this.sealWithIdentity(password, text); }
  async openWithPassword(password: string, text: string) { return this.openWithIdentity(password, text); }
  async validateHardwareCapsule() {}
  close() {}
}
const SECRET = "synthetic-stream-unit-key-no-account";
const PASSWORD = "synthetic-stream-unit-password";
const REF = "{{stream.unit_key}}";
const CONSUMER = "unit:stream:source";
const ENDPOINT = "https://unit.invalid/v1/messages";
const encoder = new TextEncoder();
const vaults: CredentialVault[] = [];
const roots: string[] = [];
const disposers: (() => void)[] = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.restoreAllMocks();
  for (const vault of vaults.splice(0)) vault.close();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture(now?: () => number) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-stream-unit-"));
  roots.push(root);
  const vault = new CredentialVault({ path: join(root, "vault.json"), codec: new LifecycleCodec(), now, sessionMs: now ? 1000 : 60_000 });
  vaults.push(vault);
  await vault.setup(PASSWORD);
  const entry = await vault.create({ key: "stream.unit_key", value: SECRET, expectedRevision: 0 });
  await vault.bind(CONSUMER, REF, 1);
  const source = new AbortController();
  disposers.push(() => source.abort());
  const policy: StreamingCredentialPolicy = {
    endpoint: ENDPOINT, method: "POST", consumer: CONSUMER, reference: REF,
    header: "x-unit-key", prefix: "Unit ", signal: source.signal, assertCurrent: () => {}, lifetimeMs: 5000,
  };
  const revision = async () => (await vault.status()).revision;
  return { vault, entry, source, policy, revision };
}

function held(type = "text/event-stream") {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    pull() { pulls++; },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  return {
    response: new Response(body, { headers: { "content-type": type, "x-private": SECRET, "set-cookie": SECRET } }),
    push(text: string) { controller!.enqueue(encoder.encode(text)); },
    end() { controller!.close(); },
    get pulls() { return pulls; }, get cancelled() { return cancelled; },
  };
}
const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe("Core Vault streaming transport (isolated units, real store and ReadableStreams)", () => {
  it("injects real Bearer Authorization privately and rejects caller auth shadowing", async () => {
    const f = await fixture();
    let sends = 0;
    const network: typeof fetch = async (_input, init) => {
      sends++;
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${SECRET}`);
      return new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
    };
    const fetcher = new VaultStreamingHttp(network).createFetch(f.vault, { ...f.policy, header: "Authorization", prefix: "Bearer " });
    expect(await (await fetcher(ENDPOINT, { method: "POST" })).json()).toEqual({ ok: true });
    await expect(fetcher(ENDPOINT, { method: "POST", headers: { aUtHoRiZaTiOn: "caller" } })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    expect(sends).toBe(1);
    for (const header of ["Proxy-Authorization", "Cookie", "Set-Cookie", "Connection", "Content-Type", "TE", "Host"]) {
      expect(() => new VaultStreamingHttp(network).createFetch(f.vault, { ...f.policy, header })).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });

  it("uses the canonical grant endpoint rules, excluding even empty query/fragment", async () => {
    const f = await fixture();
    for (const endpoint of [
      `${ENDPOINT}?`, `${ENDPOINT}?q=1`, `${ENDPOINT}#`, `${ENDPOINT}#fragment`,
      "https://UNIT.invalid/v1/messages", "https://unit.invalid:443/v1/messages",
      "https://unit.invalid/v1/../v1/messages", "https://unit.invalid", "https://user@unit.invalid/v1/messages",
      `https://unit.invalid/${"x".repeat(1000)}`,
    ]) {
      expect(() => new VaultStreamingHttp().createFetch(f.vault, { ...f.policy, endpoint })).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });

  it.each(["request", "init"])("directly observes the actual %s signal and cleans its listener", async origin => {
    const f = await fixture();
    const wire = held();
    const inputOwner = new AbortController();
    const initOwner = new AbortController();
    const input = new Request(ENDPOINT, { method: "POST", signal: inputOwner.signal });
    const actual = origin === "request" ? input.signal : initOwner.signal;
    const add = vi.spyOn(actual, "addEventListener");
    const remove = vi.spyOn(actual, "removeEventListener");
    const fetcher = new VaultStreamingHttp(async () => wire.response).createFetch(f.vault, f.policy);
    const response = await fetcher(input, origin === "request" ? undefined : { signal: initOwner.signal });
    expect(add).toHaveBeenCalledWith("abort", expect.any(Function), { once: true });
    if (origin === "init") {
      inputOwner.abort(); // init overrides input; this old owner must not cancel the response.
      expect(wire.cancelled).toBe(false);
    }
    const failed = expect(response.text()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    (origin === "request" ? inputOwner : initOwner).abort(new Error(SECRET));
    await failed;
    expect(wire.cancelled).toBe(true);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("removes actual caller signal listeners on successful completion and body cancellation", async () => {
    const f = await fixture();
    for (const cancel of [false, true]) {
      const owner = new AbortController();
      const remove = vi.spyOn(owner.signal, "removeEventListener");
      const fetcher = new VaultStreamingHttp(async () => new Response('{}', { headers: { "content-type": "application/json" } }))
        .createFetch(f.vault, f.policy);
      const response = await fetcher(ENDPOINT, { method: "POST", signal: owner.signal });
      if (cancel) await response.body!.cancel(); else await response.json();
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    }
  });

  it.each(["POST", "GET", "DELETE"])("preserves only checked protocol/session/request IDs on real %s success", async method => {
    const f = await fixture();
    const fetcher = new VaultStreamingHttp(async () => new Response('{"ok":true}', { headers: {
      "content-type": "application/json; charset=utf-8",
      "Mcp-Session-Id": "synthetic-session-123", "Mcp-Protocol-Version": "2025-03-26",
      "x-request-id": "synthetic-native-request", "request-id": "synthetic-anthropic-request",
      authorization: SECRET, "set-cookie": SECRET, location: `https://unit.invalid/${SECRET}`,
      "www-authenticate": SECRET, "x-private": SECRET,
    } })).createFetch(f.vault, { ...f.policy, method });
    const response = await fetcher(ENDPOINT, { method });
    expect(response.status).toBe(200);
    expect([...response.headers.entries()]).toEqual([
      ["content-type", "application/json"], ["mcp-protocol-version", "2025-03-26"],
      ["mcp-session-id", "synthetic-session-123"], ["request-id", "synthetic-anthropic-request"],
      ["x-request-id", "synthetic-native-request"],
    ]);
    expect(await response.json()).toEqual({ ok: true });
  });

  it.each(["mcp-session-id", "mcp-protocol-version", "request-id", "x-request-id", "content-type"])(
    "rejects ordinary reflections in allowed %s success metadata before exposing Response", async header => {
      const f = await fixture();
      const escaped = JSON.stringify(SECRET).replace(/s/gu, "\\u0073");
      for (const content of [SECRET, encodeURIComponent(SECRET), Buffer.from(SECRET).toString("base64"), escaped]) {
        const wire = held("application/json");
        const expectedHeader = header === "content-type" ? `application/json; private=${content}` : content;
        const fetcher = new VaultStreamingHttp(async () => {
          const response = new Response(wire.response.body, { headers: {
            "content-type": "application/json", [header]: expectedHeader,
          } });
          // Verify the actual Headers-normalized upstream value, not a surrogate test string.
          expect(response.headers.get(header)).toBe(expectedHeader);
          return response;
        }).createFetch(f.vault, f.policy);
        await expect(fetcher(ENDPOINT, { method: "POST" })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
        expect(wire.cancelled).toBe(true);
      }
    },
  );

  it("accepts harmless quoted Content-Type parameters without releasing their raw metadata", async () => {
    const f = await fixture();
    const fetcher = new VaultStreamingHttp(async () => new Response('{}', { headers: {
      "content-type": 'application/json; charset="utf-8"; profile="ordinary-safe-value"',
    } })).createFetch(f.vault, f.policy);
    const response = await fetcher(ENDPOINT, { method: "POST" });
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({});
  });

  it("bounds each allowed metadata value and rejects non-token controls/whitespace", async () => {
    const f = await fixture();
    for (const [header, content] of [
      ["mcp-session-id", "s".repeat(1025)], ["mcp-protocol-version", "v".repeat(65)],
      ["x-request-id", "r".repeat(257)], ["request-id", "r".repeat(257)],
      ["mcp-session-id", "has space"], ["mcp-session-id", "has\ttab"],
    ]) {
      const fetcher = new VaultStreamingHttp(async () => new Response('{}', { headers: {
        "content-type": "application/json", [header!]: content!,
      } })).createFetch(f.vault, f.policy);
      await expect(fetcher(ENDPOINT, { method: "POST" })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });

  it("returns actual 202 notification status without content-type/body, cancelling any upstream body", async () => {
    const f = await fixture();
    for (const hasBody of [false, true]) {
      const wire = held();
      const fetcher = new VaultStreamingHttp(async () => new Response(hasBody ? wire.response.body : null, {
        status: 202, headers: { "mcp-session-id": "notification-session" },
      })).createFetch(f.vault, f.policy);
      const response = await fetcher(ENDPOINT, { method: "POST" });
      expect(response.status).toBe(202);
      expect(response.body).toBeNull();
      expect(response.headers.get("content-type")).toBeNull();
      expect(response.headers.get("mcp-session-id")).toBe("notification-session");
      expect(await response.text()).toBe("");
      if (hasBody) expect(wire.cancelled).toBe(true); else await wire.response.body!.cancel();
    }
  });

  it.each([["GET", 405], ["POST", 404], ["POST", 401], ["POST", 429], ["DELETE", 500]] as const)(
    "preserves actual %s %s HTTP errors with EMPTY body/headers and no fallback dispatch", async (method, status) => {
      const f = await fixture();
      const wire = held();
      wire.push(SECRET);
      let sends = 0;
      const fetcher = new VaultStreamingHttp(async () => {
        sends++;
        return new Response(wire.response.body, { status, statusText: SECRET, headers: {
          "content-type": "application/json", "mcp-session-id": SECRET,
          "www-authenticate": `Bearer ${SECRET}`, location: SECRET, "x-request-id": SECRET,
        } });
      }).createFetch(f.vault, { ...f.policy, method });
      const response = await fetcher(ENDPOINT, { method });
      expect(response.status).toBe(status);
      expect(response.body).toBeNull();
      expect(await response.text()).toBe("");
      expect([...response.headers]).toEqual([]);
      expect(response.statusText).toBe("");
      expect(response.url).toBe("");
      expect(wire.cancelled).toBe(true);
      expect(sends).toBe(1);
    },
  );

  it("rejects a network response already marked redirected even with a final 200", async () => {
    const f = await fixture();
    const fetcher = new VaultStreamingHttp(async () => {
      const response = new Response('{}', { headers: { "content-type": "application/json" } });
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    }).createFetch(f.vault, f.policy);
    await expect(fetcher(ENDPOINT, { method: "POST" })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });

  it.each([300, 301, 302, 303, 304, 305, 307, 308, 399])("rejects actual redirect status %s without exposing metadata", async status => {
    const f = await fixture();
    const fetcher = new VaultStreamingHttp(async () => new Response(null, { status, headers: { location: ENDPOINT } }))
      .createFetch(f.vault, f.policy);
    await expect(fetcher(ENDPOINT, { method: "POST" })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });

  it("pins Request|string|URL, injects only in Core, and returns safe metadata with real backpressure", async () => {
    const f = await fixture();
    for (const kind of ["request", "string", "url"]) {
      const wire = held();
      let calls = 0;
      const network: typeof fetch = async (input, init) => {
        calls++;
        expect(input).toBe(ENDPOINT);
        expect(init?.redirect).toBe("manual");
        expect(init?.credentials).toBe("omit");
        expect(new Headers(init?.headers).get("x-unit-key")).toBe(`Unit ${SECRET}`);
        expect(init?.body).toEqual(encoder.encode("{}"));
        return wire.response;
      };
      const fetcher = new VaultStreamingHttp(network).createFetch(f.vault, f.policy);
      const input = kind === "request" ? new Request(ENDPOINT, { method: "POST", body: "{}" })
        : kind === "url" ? new URL(ENDPOINT) : ENDPOINT;
      const response = await fetcher(input, kind === "request" ? undefined : { method: "POST", body: "{}" });
      expect(calls).toBe(1);
      expect(response.url).toBe("");
      expect(response.statusText).toBe("");
      expect([...response.headers.keys()]).toEqual(["content-type"]);
      expect(wire.pulls).toBe(0);
      const reader = response.body!.getReader();
      const first = reader.read();
      await turn();
      wire.push('data: {"text":"ok"}\n\n');
      expect(new TextDecoder().decode((await first).value)).toContain('"ok"');
      const pulls = wire.pulls;
      await turn();
      expect(wire.pulls).toBe(pulls);
      await reader.cancel();
      expect(wire.cancelled).toBe(true);
    }
  });

  it.each(["lock", "revoke-reapprove", "delete-recreate", "replace", "metadata", "close"])(
    "aborts a held response synchronously on %s; never resurrects it", async action => {
      const f = await fixture();
      const wire = held();
      const fetcher = new VaultStreamingHttp(async () => wire.response).createFetch(f.vault, f.policy);
      const response = await fetcher(ENDPOINT, { method: "POST" });
      const reading = response.body!.getReader().read();
      // Observe rejection immediately, before the mutation can reject this held read.
      const failed = expect(reading).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
      if (action === "lock") {
        const locked = f.vault.lock();
        expect(wire.cancelled).toBe(true);
        const state = await locked;
        await f.vault.unlockWithPassword(PASSWORD, state.epoch);
      } else if (action === "revoke-reapprove") {
        await f.vault.revokeUses(f.entry.id, await f.revision());
        await f.vault.bind(CONSUMER, REF, await f.revision());
      } else if (action === "delete-recreate") {
        await f.vault.remove(f.entry.id, { expectedRevision: await f.revision() });
        await f.vault.create({ key: "stream.unit_key", value: SECRET, expectedRevision: await f.revision() });
        await f.vault.bind(CONSUMER, REF, await f.revision());
      } else if (action === "replace") {
        await f.vault.replace(f.entry.id, { value: "synthetic-replacement", expectedRevision: await f.revision() });
      } else if (action === "metadata") {
        await f.vault.updateMetadata(f.entry.id, { description: "updated", hints: [], expectedRevision: await f.revision() });
      } else f.vault.close();
      await failed;
      expect(wire.cancelled).toBe(true);
    },
  );

  it("finishes a bounded JSON body and releases the use rather than aborting a completed result", async () => {
    const f = await fixture();
    const wire = held("application/json");
    const fetcher = new VaultStreamingHttp(async () => wire.response).createFetch(f.vault, f.policy);
    const response = await fetcher(ENDPOINT, { method: "POST" });
    const reading = response.json();
    wire.push('{"text":');
    await turn();
    wire.push('"complete"}');
    wire.end();
    expect(await reading).toEqual({ text: "complete" });
    await f.vault.lock();
    expect(response.bodyUsed).toBe(true);
  });

  it("cancels on source and Request signals, without leaking reasons", async () => {
    for (const source of [true, false]) {
      const f = await fixture();
      const wire = held();
      const request = new AbortController();
      const fetcher = new VaultStreamingHttp(async () => wire.response).createFetch(f.vault, f.policy);
      const response = await fetcher(ENDPOINT, { method: "POST", signal: request.signal });
      const failed = expect(response.text()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
      (source ? f.source : request).abort(new Error(SECRET));
      await failed;
      expect(wire.cancelled).toBe(true);
    }
  });

  it("reaps abandoned bodies at the bounded total lifetime", async () => {
    const f = await fixture();
    const wire = held();
    const fetcher = new VaultStreamingHttp(async () => wire.response)
      .createFetch(f.vault, { ...f.policy, lifetimeMs: 100 });
    const response = await fetcher(ENDPOINT, { method: "POST" });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(wire.cancelled).toBe(true);
    await expect(response.text()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });

  it.each(["sse-direct", "sse-escaped", "json-escaped", "base64"])(
    "withholds ordinary %s reflection split across network chunks", async format => {
      const f = await fixture();
      const isJson = format === "json-escaped";
      const wire = held(isJson ? "application/json" : "text/event-stream");
      const fetcher = new VaultStreamingHttp(async () => wire.response).createFetch(f.vault, f.policy);
      const response = await fetcher(ENDPOINT, { method: "POST" });
      const escaped = [...SECRET].map(char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
      const content = format.endsWith("escaped") ? escaped : format === "base64" ? Buffer.from(SECRET).toString("base64") : SECRET;
      const frame = `${isJson ? "" : "data: "}{"text":"${content}"}${isJson ? "" : "\n\n"}`;
      const failed = expect(response.text()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
      const midpoint = Math.floor(frame.length / 2);
      wire.push(frame.slice(0, midpoint));
      await turn();
      wire.push(frame.slice(midpoint));
      if (isJson) wire.end();
      await failed;
      expect(wire.cancelled || isJson).toBe(true);
    },
  );

  it("rejects alternate paths, methods, auth/cookie/hop headers before network and redirects after headers", async () => {
    const f = await fixture();
    let calls = 0;
    const fetcher = new VaultStreamingHttp(async () => { calls++; return new Response(null, { status: 302, headers: { location: `https://unit.invalid/${SECRET}` } }); })
      .createFetch(f.vault, f.policy);
    for (const path of [`${ENDPOINT}/child`, `${ENDPOINT}?q=1`, "http://unit.invalid/v1/messages", "https://other.invalid/v1/messages"]) {
      await expect(fetcher(path, { method: "POST" })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
    await expect(fetcher(ENDPOINT, { method: "GET" })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    for (const name of ["authorization", "cookie", "connection", "te", "x-unit-key", "proxy-authorization"]) {
      await expect(fetcher(ENDPOINT, { method: "POST", headers: { [name]: "shadow" } })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
    expect(calls).toBe(0);
    await expect(fetcher(ENDPOINT, { method: "POST" })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    expect(calls).toBe(1);
    expect(() => new VaultStreamingHttp().createFetch(f.vault, { ...f.policy, endpoint: "http://unit.invalid/" })).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });

  it("drops raw network and source assertion errors", async () => {
    const f = await fixture();
    for (const failSource of [false, true]) {
      const fetcher = new VaultStreamingHttp(async () => { throw new Error(SECRET); }).createFetch(f.vault, {
        ...f.policy, assertCurrent: () => { if (failSource) throw new Error(SECRET); },
      });
      try {
        await fetcher(ENDPOINT, { method: "POST" });
        throw new Error("EXPECTED_SAFE_FAILURE");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect(error).toHaveProperty("message", "CREDENTIAL_HTTP_UNAVAILABLE");
        expect(error).not.toHaveProperty("cause");
      }
    }
  });

  it("bounds request bytes, JSON and individual SSE frames", async () => {
    const f = await fixture();
    let calls = 0;
    const fetcher = new VaultStreamingHttp(async () => { calls++; return new Response('{}', { headers: { "content-type": "application/json" } }); })
      .createFetch(f.vault, f.policy);
    await expect(fetcher(ENDPOINT, { method: "POST", body: "x".repeat(16 * 1024 * 1024 + 1) })).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    expect(calls).toBe(0);
    for (const type of ["application/json", "text/event-stream"]) {
      const wire = held(type);
      const fetcher = new VaultStreamingHttp(async () => wire.response).createFetch(f.vault, f.policy);
      const response = await fetcher(ENDPOINT, { method: "POST" });
      const failed = expect(response.text()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
      wire.push("x".repeat(1024 * 1024 + 1));
      await failed;
      expect(wire.cancelled).toBe(true);
    }
  });

  it("keeps capability active through body completion, not headers, and never renews on chunks", async () => {
    let now = 1000;
    const f = await fixture(() => now);
    const wire = held();
    const fetcher = new VaultStreamingHttp(async () => wire.response).createFetch(f.vault, f.policy);
    const response = await fetcher(ENDPOINT, { method: "POST" });
    const reader = response.body!.getReader();
    const first = reader.read();
    now = 1500;
    wire.push('data: {"text":"safe"}\n\n');
    await first;
    expect((await f.vault.status()).expiresAt).toBe(2000);
    now = 2000;
    await f.vault.status();
    await expect(reader.read()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    expect(wire.cancelled).toBe(true);
  });
});
