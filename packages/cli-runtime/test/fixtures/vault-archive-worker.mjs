// Runs only the trusted archive's production crypto worker, never a Promi entry.
// All values are synthetic fixtures. Emit status booleans, never key material.
import { realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

let worker;
let deadline;
const pending = new Map();
let serial = 0;
const failPending = () => {
  for (const ticket of pending.values()) ticket.reject(new Error("CRYPTO"));
  pending.clear();
};

try {
  const root = realpathSync(process.argv[2]);
  const entry = realpathSync(join(root, "packages/core/dist/crypto-worker.mjs"));
  const offset = relative(root, entry);
  if (offset === ".." || offset.startsWith(`..${sep}`)) throw new Error("CRYPTO");
  worker = new Worker(pathToFileURL(entry), { execArgv: [] });
  worker.on("error", failPending);
  worker.on("exit", failPending);
  worker.on("message", reply => {
    const ticket = pending.get(reply?.id);
    if (!ticket) return failPending();
    pending.delete(reply.id);
    if (reply.ok === true && typeof reply.value === "string") ticket.resolve(reply.value);
    else ticket.reject(new Error("CRYPTO"));
  });
  const run = request => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, request });
  });
  const verify = async () => {
    const identity = await run({ op: "generate" });
    const plaintext = '{"synthetic":"archive worker fixture only"}';
    const ciphertext = await run({ op: "sealIdentity", identity, text: plaintext });
    if (ciphertext.includes(plaintext) || await run({ op: "openIdentity", identity, text: ciphertext }) !== plaintext) throw new Error("CRYPTO");
    const password = "synthetic-archive-recovery-fixture-only";
    // Deliberately use the production worker/default work factor, not a fixture KDF.
    const recovery = await run({ op: "sealPassword", password, text: identity });
    if (recovery.includes(identity) || await run({ op: "openPassword", password, text: recovery }) !== identity) throw new Error("CRYPTO");
    let wrongPasswordRejected = false;
    try { await run({ op: "openPassword", password: "synthetic-wrong-password", text: recovery }); }
    catch { wrongPasswordRejected = true; }
    if (!wrongPasswordRejected) throw new Error("CRYPTO");
    // A rejected decrypt must not kill the worker or poison the next operation.
    if (await run({ op: "openIdentity", identity, text: ciphertext }) !== plaintext) throw new Error("CRYPTO");
  };
  await Promise.race([
    verify(),
    new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("CRYPTO")), 40_000); }),
  ]);
  process.stdout.write(JSON.stringify({ identityRoundtrip: true, productionPasswordRecovery: true, wrongPasswordRejected: true, workerUsableAfterRejection: true, applicationStarted: false }));
} catch {
  process.stderr.write("Packaged crypto worker verification failed; private diagnostics suppressed.\n");
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  if (worker) await worker.terminate();
}
