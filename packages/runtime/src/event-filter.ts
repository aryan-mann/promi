import { CodemodeSandbox } from "@earendil-works/pi-codemode";

export type FilterDecision = "match" | "skip" | "error";

/** One page per fresh VM. Data travels only through the disposable store, not JS source.
 * No tool table, model, persistent store or network. Only host-validated decisions escape. */
export function createEventFilter() {
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 32 * 1024 * 1024 });
  return {
    async evaluate(code: string, events: readonly unknown[], signal: AbortSignal): Promise<FilterDecision[]> {
      if (!events.length || !code.trim()) return events.map(() => "match");
      const failed = () => events.map((): FilterDecision => "error");
      const run = sandbox.start(`
        const test = async (event) => {\n${code}\n};
        const decisions = [];
        for (const event of load('events')) {
          try { const match = await test(event); decisions.push(match === true ? 'match' : match === false ? 'skip' : 'error'); }
          catch { decisions.push('error'); }
        }
        return decisions;`, {
        startedAt: Date.now(), seed: 0, signal, timeoutMs: 1000, store: { events }, tools: [],
        onCall() { throw new Error("Event filters cannot call tools"); },
      });
      try {
        const result = await run.result;
        const values: unknown = result.ok ? result.value : undefined;
        if (!Array.isArray(values) || values.length !== events.length) return failed();
        return values.map((v: unknown) => v === "match" || v === "skip" ? v : "error");
      } catch { return failed(); }
      finally { await run.joined; }
    },
    close: () => sandbox.close(),
  };
}
