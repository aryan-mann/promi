import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

// Page -> viewer: 0 + raw bytes, 1 + two big-endian uint16s (cols, rows).
// Viewer -> page: 0 + VT bytes, 1 ready, 2 + a public failure message.
function size(frame) {
  if (frame?.length !== 5 || frame[0] !== 1) throw "disconnect";
  const cols = frame[1] * 256 + frame[2], rows = frame[3] * 256 + frame[4];
  if (cols < 12 || cols > 350 || rows < 3 || rows > 120) throw "disconnect";
  return [String(cols), String(rows)];
}

export async function view(client, address, check, { signal, messages, send }) {
  const reader = messages[Symbol.asyncIterator]();
  const first = await Promise.race([reader.next(), delay(10000, null, { signal, ref: false })]);
  const dimensions = size(first?.value);
  await check();
  signal.throwIfAborted();
  const child = spawn(client.python, ["-I", "-B", "-S", client.helper, client.hc, address, ...dimensions],
    { cwd: "/", env: client.env, stdio: ["pipe", "pipe", "ignore"] });
  const closed = new Promise(resolve => child.once("close", resolve));
  const failure = new Promise((_, reject) => {
    child.once("error", () => reject("python"));
    child.stdin.on("error", () => reject("exit"));
  });
  const done = new AbortController();
  const stopped = AbortSignal.any([signal, done.signal]);
  const detach = () => {
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill("SIGTERM");
  };
  stopped.addEventListener("abort", detach, { once: true });
  let ready = false, delivery;
  async function output() {
    for await (const block of child.stdout) {
      if (!ready) {
        // hc has entered raw mode and produced a paint. Validate again before
        // releasing ANY bytes, including errors from a raced attach.
        await check();
      }
      for (let i = 0; i < block.length; i += 16383) {
        stopped.throwIfAborted();
        await (delivery = send(Buffer.concat([Buffer.of(0), block.subarray(i, i + 16383)])));
        if (!ready) {
          stopped.throwIfAborted();
          ready = true;
          await (delivery = send(Uint8Array.of(1)));
        }
      }
    }
    await check();
    throw "exit";
  }
  async function input() {
    while (!stopped.aborted) {
      const { value, done } = await reader.next();
      if (done) return;
      if (value[0] === 1) size(value);
      else if (!ready || value[0] !== 0 || value.length < 2 || value.length > 16384) throw "disconnect";
      await check();
      stopped.throwIfAborted();
      const prefix = Buffer.alloc(2);
      prefix.writeUInt16BE(value.length);
      await new Promise((resolve, reject) => {
        child.stdin.write(Buffer.concat([prefix, value]), error => error ? reject("exit") : resolve());
      });
    }
  }
  async function watch() {
    const deadline = Date.now() + 12000;
    while (!stopped.aborted) {
      await delay(2000, undefined, { signal: stopped });
      if (!ready && Date.now() > deadline) throw "exit";
      await check();
    }
  }
  try {
    await Promise.race([output(), input(), watch(), failure]);
  } finally {
    done.abort();
    const force = setTimeout(() => child.kill("SIGKILL"), 1500);
    await closed;
    clearTimeout(force);
    await delivery?.catch(() => {});
  }
}
