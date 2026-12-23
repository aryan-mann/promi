import { describe, expect, it } from "vitest";
import { validator } from "./schema.js";
import { TranscriptUsageSchema } from "./transcript.js";

const parse = validator(TranscriptUsageSchema);
const usage = { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 5,
  cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } };
describe("native usage provenance contract", () => {
  it.each([false, true])("preserves native cost.totalFromProvider=%s", totalFromProvider => {
    const value = { ...usage, cost: { ...usage.cost, totalFromProvider } };
    expect(parse.parse(value)).toEqual(value);
  });
  it("retains old usage without inventing billing provenance", () => {
    expect(parse.parse(usage)).toEqual(usage);
  });
  it("keeps cost fields strict rather than stripping or accepting arbitrary provider data", () => {
    for (const value of ["true", 1, {}, null]) expect(() => parse.parse({ ...usage, cost: { ...usage.cost, totalFromProvider: value } })).toThrow();
    expect(() => parse.parse({ ...usage, cost: { ...usage.cost, unexpected: true } })).toThrow();
    expect(() => parse.parse({ ...usage, cost: { ...usage.cost, total: -1 } })).toThrow();
  });
});
