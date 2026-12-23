// Real age encryption/decryption; only fixture encryption's scrypt cost is reduced.
// Never package this worker as the production vault worker.
import { parentPort } from "node:worker_threads";
import { runAgeOperation } from "../../src/core/vault/age-operations.mjs";

if (!parentPort) throw new Error("CRYPTO");
const port = parentPort;
let tail = Promise.resolve();
port.on("message", (message) => {
  tail = tail.then(async () => {
    try {
      const value = await runAgeOperation(message.request, 10);
      port.postMessage({ id: message.id, ok: true, value });
    } catch {
      port.postMessage({ id: message.id, ok: false });
    }
  });
});
