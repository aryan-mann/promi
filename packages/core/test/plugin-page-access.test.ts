import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pluginPagePermissionsSchema, type PluginPagePermission } from "@promi/protocol";
import {
  PLUGIN_PAGE_SAVE_SHORTCUT_HELPER,
  PLUGIN_PAGE_TOOLS_HELPER,
  PluginPageAccess,
  pluginPagePolicy,
} from "../src/core/system/plugins/pages/access.js";

const roots: string[] = [];
const permission: PluginPagePermission = {
  plugin: "game", id: "board", title: "Game", source: "/reviewed/source", fingerprint: "a".repeat(64),
  permissions: { capabilities: ["scripts", "file.read", "file.save"], reason: "Run the game and save its score." }, remembered: false, revocation: 0,
};
function store(now?: () => number) { const root = mkdtempSync(join(tmpdir(), "page-access-")); roots.push(root); const file = join(root, "approvals.json"); return { access: new PluginPageAccess(file, now), file }; }
const fingerprint = () => permission.fingerprint;
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("plugin page user approvals", () => {
  it("refuses unsupported raw sandbox privileges, duplicate capabilities and save without read", () => {
    for (const capabilities of [["same-origin"], ["network"], ["scripts", "scripts"], ["file.save"]]) expect(pluginPagePermissionsSchema.safeParse({ capabilities, reason: "test" }).success).toBe(false);
    expect(pluginPagePermissionsSchema.safeParse({ capabilities: [], reason: "Static view" }).success).toBe(true);
  });
  it("accepts tools.call only with scripts, and a tool list only with tools.call", () => {
    const valid = (value: object) => pluginPagePermissionsSchema.safeParse({ reason: "Board", ...value }).success;
    expect(valid({ capabilities: ["scripts", "tools.call"] })).toBe(true);
    expect(valid({ capabilities: ["scripts", "tools.call"], tools: ["todo_list"] })).toBe(true);
    expect(valid({ capabilities: ["tools.call"] })).toBe(false);
    expect(valid({ capabilities: ["scripts"], tools: ["todo_list"] })).toBe(false);
    expect(valid({ capabilities: ["scripts", "tools.call"], tools: ["todo_list", "todo_list"] })).toBe(false);
    expect(valid({ capabilities: ["scripts", "tools.call"], tools: ["bad name"] })).toBe(false);
  });
  it("gives window.tools only to pages approved for tools.call, after the doctype", () => {
    const { access } = store();
    const html = "<!doctype html><title>Board</title>";
    const staticPage = { ...permission, permissions: { capabilities: [], reason: "Board" } };
    const still = access.open("one", staticPage, "/bound.json", html, "once");
    expect(access.consume("one", still.path.split("/").at(-1) ?? "", fingerprint)?.html).toBe(html);
    const plain = access.open("one", permission, "/bound.json", html, "once");
    expect(access.consume("one", plain.path.split("/").at(-1) ?? "", fingerprint)?.html)
      .toBe(`<!doctype html>${PLUGIN_PAGE_SAVE_SHORTCUT_HELPER}<title>Board</title>`);
    const withTools = { ...permission, permissions: { capabilities: ["scripts" as const, "tools.call" as const], reason: "Board" } };
    const page = access.open("one", withTools, "/bound.json", html, "once");
    const served = access.consume("one", page.path.split("/").at(-1) ?? "", fingerprint)?.html;
    expect(served).toBe(`<!doctype html>${PLUGIN_PAGE_SAVE_SHORTCUT_HELPER}${PLUGIN_PAGE_TOOLS_HELPER}<title>Board</title>`);
    expect(PLUGIN_PAGE_TOOLS_HELPER).toContain('defineProperty(window, "chats"');
    expect(access.assert(page.accessToken, "one", fingerprint, "tools.call")).toBeDefined();
    expect(() => access.assert(plain.accessToken, "one", fingerprint, "tools.call")).toThrow("not approved for tools.call");
  });
  it("requires approval; allow once is session-bound, non-persistent and releasable", () => {
    const { access } = store();
    expect(() => access.open("one", permission, "/bound.json", "<script>play()</script>")).toThrow("Approve");
    const opened = access.open("one", permission, "/bound.json", "<script>play()</script>", "once");
    expect(access.approvals()).toEqual([]);
    expect(access.assert(opened.accessToken, "one", fingerprint, "file.save").file).toBe("/bound.json");
    expect(() => access.assert(opened.accessToken, "two", fingerprint)).toThrow("expired or was revoked");
    access.close("two", opened.accessToken);
    expect(access.assert(opened.accessToken, "one", fingerprint)).toBeDefined();
    access.close("one", opened.accessToken);
    expect(() => access.assert(opened.accessToken, "one", fingerprint)).toThrow("expired or was revoked");
  });
  it("remembers only the exact reviewed source/content/request; survives a new store and revokes live grants", () => {
    const { access, file } = store();
    const first = access.open("one", permission, "/bound.json", "approved", "remember");
    const restored = new PluginPageAccess(file);
    expect(restored.remembered(permission.fingerprint)).toBe(true);
    expect(restored.open("two", permission, "/bound.json", "approved")).toBeDefined();
    const changed = { ...permission, source: "/different/source", fingerprint: "b".repeat(64) };
    expect(() => access.open("one", changed, "/bound.json", "changed")).toThrow("Approve");
    access.revoke(permission.fingerprint);
    expect(access.remembered(permission.fingerprint)).toBe(false);
    expect(access.revocation(permission.fingerprint)).toBe(1);
    expect(() => access.assert(first.accessToken, "one", fingerprint)).toThrow("revoked");
  });
  it("refuses undeclared bridge capabilities and invalidates changed/disabled page authority", () => {
    const { access } = store();
    const readOnly = { ...permission, permissions: { capabilities: ["file.read"] as const, reason: "Read only" } };
    const opened = access.open("one", { ...readOnly, permissions: { ...readOnly.permissions, capabilities: [...readOnly.permissions.capabilities] } }, "/bound.json", "static", "once");
    expect(() => access.assert(opened.accessToken, "one", fingerprint, "file.save")).toThrow("not approved");
    expect(() => access.assert(opened.accessToken, "one", () => "b".repeat(64))).toThrow("changed");
    expect(() => access.assert(opened.accessToken, "one", fingerprint)).toThrow("revoked");
  });
  it("invalidates active authority when the source disappears, even if it later returns", () => {
    const { access } = store();
    const opened = access.open("one", permission, "/bound.json", "static", "once");
    expect(() => access.assert(opened.accessToken, "one", () => { throw new Error("disabled"); })).toThrow("unavailable");
    expect(() => access.assert(opened.accessToken, "one", fingerprint)).toThrow("revoked");
    expect(access.consume("one", opened.path.split("/").at(-1) ?? "", fingerprint)).toBeUndefined();
  });
  it("issues a separate single-use document capability without exposing bridge authority in HTML", () => {
    const { access } = store();
    const opened = access.open("one", permission, "/bound.json", "<script>play()</script>", "once");
    const token = opened.path.split("/").at(-1) ?? "";
    expect(access.consume("two", token, fingerprint)).toBeUndefined();
    const document = access.consume("one", token, fingerprint);
    expect(document?.html).toBe(`${PLUGIN_PAGE_SAVE_SHORTCUT_HELPER}<script>play()</script>`);
    expect(document?.html).not.toContain(opened.accessToken);
    expect(document?.policy).toContain("sandbox allow-scripts");
    expect(access.consume("one", token, fingerprint)).toBeUndefined();
  });
  it("expires document/access authority and discards revoked pending documents", () => {
    let now = 0;
    const { access } = store(() => now);
    const opened = access.open("one", permission, "/bound.json", "page", "once");
    now = 60_001;
    expect(access.consume("one", opened.path.split("/").at(-1) ?? "", fingerprint)).toBeUndefined();
    now = 24 * 60 * 60 * 1000 + 1;
    expect(() => access.assert(opened.accessToken, "one", fingerprint)).toThrow("expired");
    const next = access.open("one", permission, "/bound.json", "page", "remember");
    access.revoke(permission.fingerprint);
    expect(access.consume("one", next.path.split("/").at(-1) ?? "", fingerprint)).toBeUndefined();
  });
  it("fails closed for corrupt/forward-version approvals without overwriting them", () => {
    const { access, file } = store();
    for (const content of ['{"version":2,"approvals":[]}', 'broken']) {
      writeFileSync(file, content);
      expect(() => access.remembered(permission.fingerprint)).toThrow();
      expect(() => access.open("one", permission, "/bound.json", "page", "remember")).toThrow();
      expect(readFileSync(file, "utf8")).toBe(content);
    }
  });
  it("generates least-privilege document policies without weakening the app policy", () => {
    const denied = pluginPagePolicy([]), approved = pluginPagePolicy(["scripts", "downloads"]);
    expect(denied).toContain("script-src 'none'");
    expect(denied).toMatch(/; sandbox$/);
    expect(approved).toContain("script-src 'unsafe-inline'");
    expect(approved).toContain("sandbox allow-scripts allow-downloads");
    for (const policy of [denied, approved]) {
      expect(policy).toContain("connect-src 'none'");
      expect(policy).toContain("form-action 'none'");
      expect(policy).toContain("frame-src 'none'");
      expect(policy).not.toContain("allow-same-origin");
      expect(policy).not.toContain("https:");
    }
  });
});

describe("plugin page save shortcut", () => {
  interface FakeButton { label: string; disabled?: boolean; hidden?: boolean; marked?: boolean; clicks: number }

  function page(buttons: FakeButton[]) {
    const window = Object.assign(new EventTarget(), { parent: {} });
    const element = (button: FakeButton) => ({
      get disabled() { return button.disabled ?? false; },
      textContent: button.label,
      value: undefined,
      getAttribute: () => null,
      getClientRects: () => (button.hidden ? [] : [{}]),
      click: () => { button.clicks += 1; },
    });
    const document = {
      querySelector: () => {
        const marked = buttons.find((button) => button.marked);
        return marked ? element(marked) : null;
      },
      querySelectorAll: () => buttons.filter((button) => !button.marked).map(element),
    };
    const script = PLUGIN_PAGE_SAVE_SHORTCUT_HELPER.replace(/^<script>/, "").replace(/<\/script>$/, "");
    new Function("window", "document", "Event", script)(window, document, Event);
    const press = (keys: Record<string, unknown>): Event => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "s", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...keys });
      window.dispatchEvent(event);
      return event;
    };
    return { window, press };
  }

  it("clicks the page's Save button on Ctrl+S or Cmd+S and stops the browser's dialog", () => {
    const hidden = { label: "Save", hidden: true, clicks: 0 };
    const save = { label: " Save ", clicks: 0 };
    const other = { label: "Saved items", clicks: 0 };
    const { press } = page([hidden, other, save]);
    expect(press({ ctrlKey: true }).defaultPrevented).toBe(true);
    press({ metaKey: true, key: "S" });
    expect(save.clicks).toBe(2);
    expect(hidden.clicks + other.clicks).toBe(0);
    expect(press({ ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    press({ ctrlKey: true, repeat: true });
    expect(save.clicks).toBe(2);
  });

  it("prefers a marked button, skips disabled ones and leaves pages that handle it alone", () => {
    const marked = { label: "Store", marked: true, clicks: 0 };
    const plain = { label: "Save", clicks: 0 };
    const first = page([marked, plain]);
    first.press({ ctrlKey: true });
    expect([marked.clicks, plain.clicks]).toEqual([1, 0]);

    const disabled = { label: "Save", disabled: true, clicks: 0 };
    page([disabled]).press({ ctrlKey: true });
    expect(disabled.clicks).toBe(0);

    const handled = { label: "Save", clicks: 0 };
    const own = page([handled]);
    own.window.addEventListener("promi:save-shortcut", (event) => event.preventDefault());
    own.press({ ctrlKey: true });
    expect(handled.clicks).toBe(0);
  });

  it("saves when the host forwards the shortcut from outside the frame", () => {
    const save = { label: "Save", clicks: 0 };
    const { window } = page([save]);
    window.dispatchEvent(Object.assign(new Event("message"), { source: {}, data: { type: "promi:save-shortcut" } }));
    expect(save.clicks).toBe(0);
    window.dispatchEvent(Object.assign(new Event("message"), { source: window.parent, data: { type: "promi:save-shortcut" } }));
    expect(save.clicks).toBe(1);
  });
});
