// Stands in for speech_server.py: same protocol, no model. Behaviour comes from FAKE_MODE.
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "crash-on-start") process.exit(3);
const delay = Number(process.env.FAKE_DELAY_MS ?? "0");
setTimeout(() => {
  process.stdout.write(`${JSON.stringify({ ready: true })}\n`);
}, Number(process.env.FAKE_START_MS ?? "0"));
const lines = createInterface({ input: process.stdin });
let count = 0;
lines.on("line", (line) => {
  const request = JSON.parse(line);
  count += 1;
  if (mode === "crash-on-speak" || (mode === "crash-once" && count === 1 && !existsSync(process.env.FAKE_MARKER))) {
    if (mode === "crash-once") writeFileSync(process.env.FAKE_MARKER, "crashed");
    process.stderr.write("Traceback: boom\n");
    process.exit(1);
  }
  setTimeout(() => {
    if (request.text === "fail") {
      process.stdout.write(`${JSON.stringify({ id: request.id, ok: false, error: "Unknown voice zz" })}\n`);
      return;
    }
    // Two samples per character, so tests can tell answers apart; written in pieces.
    const pcm = Buffer.alloc(request.text.length * 4, request.text.length % 256);
    const header = Buffer.from(`${JSON.stringify({ id: request.id, ok: true, sampleRate: 24000, bytes: pcm.length })}\n`);
    const all = Buffer.concat([header, pcm]);
    const half = Math.floor(all.length / 2);
    process.stdout.write(all.subarray(0, half));
    setTimeout(() => process.stdout.write(all.subarray(half)), 2);
  }, delay);
});
