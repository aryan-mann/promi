import { CodemodeSandbox, loadQuickJSWasm, type CodemodeWasmModule } from "@earendil-works/pi-codemode";
import { describe, expect, it } from "vitest";
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }

// Native sandbox contract fixtures, NOT full service / scheduler acceptance.
// No launcher substitution, worker URL override, fake VM, or host-created joined receipt.
describe("actual native worker exit receipts (UNRUN)", () => {
  it("joined includes an actual worker launched AFTER cancellation during asynchronous wasm loading", async () => {
    const module = await loadQuickJSWasm();
    const loading = deferred<CodemodeWasmModule>();
    const started = deferred<{ receipt: Promise<void> }>();
    let count = 0, exited = false, joined = false;
    const sandbox = new CodemodeSandbox({ wasm: loading.promise, onWorkerStarted(receipt) {
      count++; void receipt.then(() => { exited = true; }); started.resolve({ receipt });
    } });
    const abort = new AbortController();
    const run = sandbox.start("for (;;) {}", { startedAt: 1, seed: 1, signal: abort.signal, onCall() { throw new Error("Unexpected call"); } });
    void run.joined.then(() => { joined = true; });
    try {
      abort.abort();
      expect(await run.result).toMatchObject({ ok: false, error: { kind: "aborted" } });
      await Promise.resolve();
      expect(count).toBe(0); expect(joined).toBe(false);
      loading.resolve(module); // Genuine native launcher now constructs its genuine worker.
      await started.promise; await run.joined;
      expect(count).toBe(1); expect(exited).toBe(true);
    } finally { loading.resolve(module); await sandbox.close(); await run.joined; }
  }, 30_000);

  it("cancels native compute AFTER the VM issued a call from inside a synchronous infinite loop", async () => {
    const started = deferred<{ receipt: Promise<void> }>(), computing = deferred<void>();
    let exited = false;
    const sandbox = new CodemodeSandbox({ onWorkerStarted(receipt) {
      void receipt.then(() => { exited = true; }); started.resolve({ receipt });
    } });
    const abort = new AbortController();
    // No await: the VM cannot be suspended waiting for a host result. The receipt is
    // emitted from inside the loop, not from a tool awaited before entering it.
    const run = sandbox.start("for (let n=0;;n++) { if(n===100000) tools.computing({}); }", {
      startedAt: 1, seed: 1, signal: abort.signal, tools: [{ name: "computing" }],
      onCall(call) { expect(call.name).toBe("computing"); computing.resolve(); },
    });
    try {
      await started.promise; await computing.promise;
      expect(run.finished).toBe(false); expect(exited).toBe(false);
      abort.abort();
      expect(await run.result).toMatchObject({ ok: false, error: { kind: "aborted" } });
      await run.joined; expect(exited).toBe(true);
    } finally { abort.abort(); await sandbox.close(); await run.joined; }
  }, 30_000);
});
