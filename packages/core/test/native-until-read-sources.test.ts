// UNRUN. Isolated registration-selection and query-policy units. These do not
// invoke a tool, impersonate an API, prove I/O, or count as built-app acceptance.
import { describe, expect, it } from "vitest";
import { createHostTools } from "@promi/runtime";
import { createNativeUntilReadSources } from "../src/core/scheduling/until-read-sources.js";
const filesystem = createHostTools({
  resolve() { throw new Error("Selection unit must never execute a tool"); },
  async bash() { throw new Error("Selection unit must never execute a process"); },
});
describe("compiled normal until read sources (UNRUN)", () => {
  it("pins the original read/ls registration objects and excludes native writes/process tools", () => {
    const sources = createNativeUntilReadSources({ filesystem });
    expect(sources.snapshot().map(r => r.tool.name)).toEqual(["read", "ls"]);
    for (const name of ["read", "ls"]) expect(sources.registration(name).tool).toBe(filesystem.tools!.find(t => t.name === name));
    for (const name of ["write", "edit", "bash", "mcp__unreviewed__read_hint"]) expect(() => sources.registration(name)).toThrow();
    expect(() => sources.assertArguments("read", { path: "public.txt", requestApproval: true })).toThrow();
    expect(() => sources.assertStructured("read", 42)).toThrow();
    expect(() => sources.assertStructured("read", "redacted public text")).not.toThrow();
  });
});
