import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CredentialVault } from "../src/core/vault/store.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";

// Focused Core transport tests, not SDK/service integration. Default production age worker.
const KEY = "synthetic-holdback-key";
const ENDPOINT = "https://unit.invalid/v1/chat/completions";
const enc = new TextEncoder();
const dec = new TextDecoder();
const delta = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`;
let vault: CredentialVault;
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "promi-sse-holdback-"));
  vault = new CredentialVault({ path: join(root, "credentials.age.json") });
  await vault.setup("synthetic-holdback-password");
  await vault.create({ key: "holdback.key", value: KEY, expectedRevision: 0 });
  await vault.bind("unit:holdback", "{{holdback.key}}", 1);
}, 120_000);
afterAll(async () => { vault?.close(); if (root) await rm(root, { recursive: true, force: true }); });
const turn = () => new Promise(resolve => setTimeout(resolve, 0));

async function held(lifetimeMs = 5000) {
  let wire!: ReadableStreamDefaultController<Uint8Array>;
  let pulls = 0;
  let cancelled = false;
  const owner = new AbortController();
  const body = new ReadableStream<Uint8Array>({ start(c) { wire = c; }, pull() { pulls++; }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const transport = new VaultStreamingHttp(async () => new Response(body, { headers: { "content-type": "text/event-stream" } })).createFetch(vault, {
    endpoint: ENDPOINT, method: "POST", consumer: "unit:holdback", reference: "{{holdback.key}}", header: "authorization", prefix: "Bearer ",
    signal: owner.signal, assertCurrent() {}, lifetimeMs,
  });
  const response = await transport(ENDPOINT, { method: "POST" });
  return { reader: response.body!.getReader(), owner, push(text: string) { wire.enqueue(enc.encode(text)); },
    bytes(bytes: Uint8Array) { wire.enqueue(bytes); }, end() { wire.close(); }, get pulls() { return pulls; }, get cancelled() { return cancelled; } };
}

describe("bounded whole-frame native SSE holdback", () => {
  it("withholds ambiguous prefix and intervening protocol frames; emits exact order only after disambiguation, then stops reading", async () => {
    const f = await held();
    try {
      expect(f.pulls).toBe(0);
      let settled = false;
      const first = f.reader.read().then(value => { settled = true; return value; });
      const frames = [delta(KEY.slice(0, 8)), ": ping\r\n\r\n", delta("! harmless café 🐈")];
      f.push(frames[0]!);
      await turn();
      expect(settled).toBe(false);
      f.push(frames[1]!);
      await turn();
      expect(settled).toBe(false);
      f.push(frames[2]!);
      expect(dec.decode((await first).value)).toBe(frames[0]);
      const pulls = f.pulls;
      await turn();
      expect(f.pulls).toBe(pulls);
      expect(dec.decode((await f.reader.read()).value)).toBe(frames[1]);
      expect(dec.decode((await f.reader.read()).value)).toBe(frames[2]);
      await turn();
      expect(f.pulls).toBe(pulls);
    } finally { await f.reader.cancel(); }
    expect(f.cancelled).toBe(true);
  });
  it("fails closed after at most 64 queued frames while an unrelated channel cannot disambiguate", async () => {
    const f = await held();
    const failed = expect(f.reader.read()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    f.push(delta(KEY.slice(0, 8)));
    for (let i = 0; i < 64; i++) f.push(": ping\n\n");
    await failed;
    expect(f.cancelled).toBe(true);
  });
  it("also caps queued bytes, not only frame count", async () => {
    const f = await held();
    const failed = expect(f.reader.read()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    f.push(delta(KEY.slice(0, 8)));
    const padding = ":" + "x".repeat(800_000) + "\n\n";
    f.push(padding); f.push(padding); f.push(padding);
    await failed;
    expect(f.cancelled).toBe(true);
  });
  it.each(["abort", "cancel", "timeout"])("discards ambiguous queued frames on %s and cancels upstream", async how => {
    const f = await held(how === "timeout" ? 100 : 5000);
    const reading = f.reader.read();
    const failed = how === "cancel" ? undefined : expect(reading).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    f.push(delta(KEY.slice(0, 8)));
    await turn();
    if (how === "cancel") { await f.reader.cancel(); expect((await reading).done).toBe(true); }
    else if (how === "abort") f.owner.abort(new Error(KEY));
    else await new Promise(resolve => setTimeout(resolve, 200));
    await failed;
    expect(f.cancelled).toBe(true);
  });
  it("releases a harmless prefix at actual EOF, including CRLF split between network reads", async () => {
    const f = await held();
    const reading = f.reader.read();
    const text = delta(KEY.slice(0, 8));
    f.push(text.slice(0, -1));
    await turn();
    f.push(text.slice(-1));
    f.end();
    expect(dec.decode((await reading).value)).toBe(text);
    expect((await f.reader.read()).done).toBe(true);
  });
  it("retains UTF-8 decoder framing, including split multibyte codepoints, and rejects malformed UTF-8", async () => {
    for (const invalid of [false, true]) {
      const f = await held();
      // End with a disambiguator: trailing "s" is a possible KEY prefix and
      // intentionally cannot be emitted while the fixture leaves upstream open.
      const text = delta("café 🐈 harmless!");
      const bytes = enc.encode(text);
      const cut = bytes.indexOf(0xc3) + 1;
      const reading = f.reader.read();
      const failed = invalid ? expect(reading).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE") : undefined;
      f.bytes(bytes.slice(0, cut));
      await turn();
      f.bytes(invalid ? new Uint8Array([0xff]) : bytes.slice(cut));
      if (invalid) { await failed; expect(f.cancelled).toBe(true); }
      else { expect(dec.decode((await reading).value)).toBe(text); await f.reader.cancel(); }
    }
  });
  it("retains the one-frame reflection split across network chunks regression", async () => {
    const f = await held();
    const reading = expect(f.reader.read()).rejects.toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    const text = delta(KEY);
    f.push(text.slice(0, 35)); await turn(); f.push(text.slice(35));
    await reading;
    expect(f.cancelled).toBe(true);
  });
});
