import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chatApprovedPluginCode, createNativeApplicationCodeConsent, PluginCodeApprovals, revokeSettingsPluginApproval,
  settingsPluginActivation } from "../src/core/system/plugins/code-consent.js";
import type { NativePluginSource } from "../src/core/system/plugins/contract.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function consent(file = join(dirs[dirs.push(mkdtempSync(join(tmpdir(), "code-consent-"))) - 1]!, "approvals.json")) {
  const controller = new AbortController();
  return { file, controller, check: createNativeApplicationCodeConsent({ approvals: new PluginCodeApprovals(file), ready: () => true, signal: controller.signal }) };
}
const source = (digest: string, root = "/profile/plugins/reading-list/.copies/a") => ({ plugin: "reading-list", root, identity: `native:${digest}`, digest }) as NativePluginSource;

describe("plugin code consent", () => {
  it("never prompts: code stays off until the person turns the plugin on", async () => {
    const { check } = consent();
    expect(await check(source("digest-a"))).toBe(false);
  });

  it("loads only the exact digest approved from the chat that asked", async () => {
    const { check } = consent();
    const approved = { plugin: "reading-list", digest: "digest-a", used: false };
    const pending = chatApprovedPluginCode.run(approved, async () => {
      expect(await check(source("digest-b"))).toBe(false);
      expect(check(source("digest-a"), () => {})).toBe(true);
      expect(approved.used).toBe(true);
      expect(check(source("digest-a"))).toBe(false);
    });
    expect(check(source("digest-a"))).toBe(false);
    await pending;
    expect(await check(source("digest-c"))).toBe(false);
  });

  it("saves Settings approvals across restarts and forgets them when turned off", async () => {
    const first = consent();
    expect(await settingsPluginActivation.run("reading-list", () => first.check(source("digest-a")))).toBe(true);
    expect(await first.check(source("digest-a"))).toBe(true);
    expect(first.check(source("digest-b"))).toBe(false);
    first.controller.abort();

    // A new process with the same profile loads the same code without asking, but not changed code or another folder.
    const restarted = consent(first.file);
    expect(await restarted.check(source("digest-a"))).toBe(true);
    expect(await restarted.check(source("digest-a", "/elsewhere"))).toBe(false);
    expect(await restarted.check(source("digest-b"))).toBe(false);

    revokeSettingsPluginApproval("reading-list");
    expect(await restarted.check(source("digest-a"))).toBe(false);
    expect(JSON.parse(readFileSync(first.file, "utf8"))).toEqual({ version: 1, plugins: {} });
  });
});
