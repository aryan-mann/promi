import { parentPort } from "node:worker_threads";
import { runAgeOperation } from "./age-operations.mjs";

if (!parentPort) throw new Error("CRYPTO");
const port = parentPort;
let tail = Promise.resolve();
port.on("message", (message) => {
  // Serial KDFs avoid multiplying memory use in a single worker.
  tail = tail.then(async () => {
    const id = message?.id;
    if (!Number.isSafeInteger(id) || id < 1) { port.close(); return; }
    try {
      const value = await runAgeOperation(message.request);
      port.postMessage({ id, ok: true, value });
    } catch {
      port.postMessage({ id, ok: false });
    }
  });
});
