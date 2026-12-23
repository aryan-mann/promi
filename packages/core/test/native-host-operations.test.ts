import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { nativeHostResult } from "../src/core/system/product-tools/host-operations.js";
import { actionResultText, runComposerAction } from "../src/core/system/contributions/composer-actions.js";
import { args, bg, fixture } from "./native-host-security.fixture.js";

// Retain the real composer parser/output workflow from the earlier fixture, but
// bind genuine task Models/root/plugin authority and durableSecurity instead of
// the earlier unconditional allow policy. No paid inference or live profile.
describe("native hidden composer host-action ingress", () => {
  it("uses an isolated task-owned tool scope for a composer action, denying ordinary nested and QuickJS calls", async () => {
    const f = await fixture(undefined, false);
    const action = f.manager.composerActions().find(a => a.id === "capture");
    if (!action) throw new Error("Manifest composer action did not load");
    expect((await f.conversation.agent(bg)).callable.some(t => t.name === "hidden_capture")).toBe(false);
    const result = await runComposerAction({
      action, request: { draft: args.draft, input: { kind: "none" } },
      dictation: { language: "en", vocabulary: [] }, directory: join(f.root, "action-cache"),
      signal: new AbortController().signal,
      run: async (params, signal) => {
        const actual = await f.start(z.record(z.string(), z.json()).parse(params), signal);
        expect(actual.isError).toBe(false);
        return actionResultText(nativeHostResult(actual));
      },
    });
    expect(result).toEqual({ status: "done", text: "HOST_ACCEPTED:original", result: "insert" });
    const rows = await f.count();
    expect(rows).toHaveLength(1);
    expect(rows[0].conversation).not.toBe(f.conversation.id);
    expect(rows[0].environmentDenials).toBe(7);
    // The host branch must acquire neither body nor judge authority. Ordinary
    // root attacks below still run the normal policy's own context acquisition.
    expect(f.counters()).toEqual({ http: 0, judge: 0, messages: 0 });
    const nested = await f.ordinary("ordinary_nested");
    expect(JSON.stringify(nested.state.outcome)).toContain("NESTED_DENIED");
    const code = await f.ordinaryCode(`return await tools.hidden_capture(${JSON.stringify(args)});`);
    // Require the actual sandbox's exact hidden call, not an unavailable/misspelled
    // codemode route that never entered the real QuickJS machine.
    expect(JSON.stringify(code)).toContain("hidden_capture");
    expect(JSON.stringify(code)).not.toContain("HOST_ACCEPTED:");
    expect(await f.count()).toHaveLength(1);
    expect((await f.conversation.agent(bg)).callable.some(t => t.name === "hidden_capture")).toBe(false);
    expect((await f.conversation.agent(bg)).tools.some(t => t.name === "hidden_capture")).toBe(false);
    expect(f.counters().http).toBe(0);
    expect(f.counters().judge).toBe(0);
  }, 120_000);
});
