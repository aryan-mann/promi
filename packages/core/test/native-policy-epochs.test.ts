import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-native-policy-")), file = join(root, "product.sqlite");
  const store = new ToolPolicyStore(file), peer = new DatabaseSync(file);
  return { store, peer, close() { peer.close(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
it("invalidates the actual global policy cache on peer SQL document edits with unchanged public revision", () => {
  const f = fixture();
  try {
    const original = f.store.snapshot(), stamp = f.store.authorityRevision("chat");
    const row = f.peer.prepare("SELECT document FROM security_policy_settings WHERE id=1").get()!;
    expect(original.policies.length).toBeGreaterThan(0);
    const changed = { ...original, activePolicyIds: original.activePolicyIds.length ? [] : [original.policies[0]!.id] };
    f.peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(JSON.stringify(changed));
    expect(f.store.revision()).toBe(original.revision);
    expect(f.store.snapshot()).toEqual(changed);
    expect(f.store.authorityRevision("chat")).not.toBe(stamp);
    f.peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(row.document as string);
    expect(f.store.snapshot()).toEqual(original);
    expect(f.store.authorityRevision("chat")).not.toBe(stamp); // A→B→A never restores authority.
  } finally { f.close(); }
});
it("retains actual chat policy tombstones across delete/recreate at the same row revision", () => {
  const f = fixture();
  try {
    const original = f.store.replaceChatOverrides({ chatId: "chat", revision: 0, policies: {} });
    const stamp = f.store.authorityRevision("chat");
    f.peer.prepare("DELETE FROM chat_security_overrides WHERE chat_id=?").run("chat");
    f.peer.prepare("INSERT INTO chat_security_overrides(chat_id,revision,document) VALUES(?,?,?)").run("chat", original.revision, JSON.stringify({ policies: {} }));
    expect(f.store.chatOverrides("chat")).toEqual(original);
    expect(f.store.authorityRevision("chat")).not.toBe(stamp);
  } finally { f.close(); }
});
it("refuses malformed native policy authority instead of treating corrupt overrides as an absent rule", () => {
  const f = fixture();
  try {
    f.store.replaceChatOverrides({ chatId: "chat", revision: 0, policies: {} });
    f.peer.prepare("UPDATE chat_security_overrides SET document=? WHERE chat_id=?").run(JSON.stringify({ policies: "invalid" }), "chat");
    expect(() => f.store.authorityRevision("chat")).toThrow("overrides are unavailable");
    f.peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run("{}");
    expect(() => f.store.snapshot()).toThrow();
  } finally { f.close(); }
});
