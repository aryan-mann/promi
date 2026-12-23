import { expect, it } from "vitest";
import { createHostTools, explainSilentFailure } from "../src/tools";

const run = (call: { name: string; arguments: object }, result: object, ..._rest: unknown[]) => explainSilentFailure(call, result as never) as any;

it("gives a failed tool result with no output an explanation", () => {
  const result = run({ name: "probe", arguments: {} }, { output: [], isError: true }, {}, {});
  expect(result.diagnostics).toEqual([{ severity: "error", code: "tool_error", message: "probe failed without any output" }]);
});

it("leaves results that already say something alone", () => {
  expect(run({ name: "p", arguments: {} }, { output: [{ type: "text", text: "boom" }], isError: true }, {}, {})).toBeUndefined();
  expect(run({ name: "p", arguments: {} }, { output: [], isError: true, diagnostics: [{ severity: "error", code: "x", message: "why" }] }, {}, {})).toBeUndefined();
  expect(run({ name: "p", arguments: {} }, { output: [], isError: false }, {}, {})).toBeUndefined();
});

it("reports a nonzero bash exit even when the command printed nothing", async () => {
  const tools = createHostTools({ resolve: () => { throw new Error("unused"); }, bash: async () => ({ exitCode: 1 }) } as never);
  const bash = (tools as unknown as { tools: { name: string; execute: Function }[] }).tools.find(tool => tool.name === "bash")!;
  const api = { output: () => {}, retainedOutput: () => ({ text: "", truncated: false }) };
  const result = await bash.execute({ usage: "u", command: "grep zzz /dev/null" }, api, {});
  expect(result.isError).toBe(true);
  expect(result.diagnostics).toEqual([{ severity: "error", code: "exit_code", message: "Command exited with code 1" }]);
});
