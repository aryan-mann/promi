import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { openPromiRuntime } from "@promi/runtime/node";
import { createModels, fauxProvider } from "@promi/runtime/models";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";
import { SessionStore } from "../src/core/chats/session-store.js";
import { CompletionHead, completionPages, migrateCompletions, recordCompletion, ProductEvents } from "../src/core/system/product-tools/events.js";
import { applyCompletionGap, applyCompletionPage, beginNativeView, finishNativeView, markNativeViewed } from "../src/core/chats/completion-reconciliation.js";

// UNRUN. Real SQLite Harness + real separate SessionStore. Explicit completion-journal
// domain tests, NOT generation-hook, HTTP, or full NativePromiService acceptance.
it("keeps a >1000 completion metadata gap lossless across reopen and actual patch receipts, including a viewed/page-read race", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-completion-journal-"));
  const paths = { databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") };
  const make = async () => {
    const models = createModels(); models.setProvider(fauxProvider({ tokensPerSecond: Infinity }).provider);
    return openPromiRuntime(paths, { models, extensions: [], policy: () => ({ kind: "allow", revision: "test" }) });
  };
  let opened = await make();
  let store = SessionStore.load(join(root, "product.sqlite"), join(root, "index.json"));
  try {
    const chat = await opened.runtime.create("owner");
    store.upsert({ id: "owner", kind: "chat", title: "Owner", sessionFile: "", createdAt: 1, updatedAt: 1 });
    let oldest;
    // Domain input uses real native DATA EntryIds; every record is an independent
    // actual native transaction. No fake Harness, storage, SessionStore or commits.
    for (let i = 0; i < 1107; i++) {
      const answer = await chat.commit(async tx => (await tx.appendEntry(chat.id, { kind: "test.completion-evidence", data: { i } })).id, bg);
      oldest ??= answer;
      await chat.commit(tx => recordCompletion(tx, chat.id, { answer, startedAt: 10 + i, replies: 1 }, 10000), bg);
    }
    await chat.commit(tx => recordCompletion(tx, chat.id, { answer: oldest!, startedAt: 10, replies: 1 }, 10000), bg);
    expect((await opened.runtime.engine.snapshot(CompletionHead, chat.id, bg))!.count).toBe(1107);
    store.close(); await opened.close();
    opened = await make(); store = SessionStore.load(join(root, "product.sqlite"), join(root, "index.json"));
    const engine = opened.runtime.engine;
    await expect(engine.commit(tx => recordCompletion(tx, chat.id, { answer: oldest!, startedAt: 10, replies: 99 }, 10000), bg)).rejects.toThrow("payload changed");
    const reconcile = async () => {
      for await (const page of completionPages(engine, chat.id, store.get("owner")!.lastCompletedAt ?? 0)) {
        expect(page.events.length).toBeLessThanOrEqual(100);
        applyCompletionPage(store, "owner", page);
      }
    };
    await reconcile();
    expect(store.get("owner")!.unreadCount).toBe(1107);
    await reconcile(); expect(store.get("owner")!.unreadCount).toBe(1107);

    // A native page was loaded before Viewed. Applying that stale page afterwards
    // must re-read the actual product view + patch receipts, not its old row object.
    const unseen = await (await opened.runtime.conversation("owner")).commit(async tx => (await tx.appendEntry(chat.id, { kind: "test.completion-evidence", data: { beforeView: true } })).id, bg);
    await engine.commit(tx => recordCompletion(tx, chat.id, { answer: unseen, startedAt: 19000, replies: 3 }, 10000), bg);
    const iterator = completionPages(engine, chat.id, store.get("owner")!.lastCompletedAt!);
    const loaded = await iterator.next();
    if (loaded.done) throw new Error("Expected durable completion page");
    const stale = loaded.value;
    await markNativeViewed(engine, chat.id, store, "owner", 10000);
    applyCompletionPage(store, "owner", stale);
    expect(store.get("owner")!.unreadCount).toBeUndefined();
    const afterView = await (await opened.runtime.conversation("owner")).commit(async tx => (await tx.appendEntry(chat.id, { kind: "test.completion-evidence", data: { i: 1107 } })).id, bg);
    await engine.commit(tx => recordCompletion(tx, chat.id, { answer: afterView, startedAt: 20000, replies: 2 }, 10000), bg);
    // Same clock millisecond: native view fence, not wall-clock equality, orders it.
    const loadedAfter = await completionPages(engine, chat.id, store.get("owner")!.lastCompletedAt!).next();
    if (loadedAfter.done) throw new Error("Expected post-view completion page");
    const page = loadedAfter.value;
    expect(page.events[0]!.at).toBeGreaterThan(store.get("owner")!.lastViewedAt!);
    // Known failure injection BEFORE the real product transaction. Native evidence
    // remains; no fake successful receipt is installed in either database.
    const failure = vi.spyOn(store, "patch").mockImplementationOnce(() => { throw new Error("injected before product patch"); });
    expect(() => applyCompletionPage(store, "owner", page)).toThrow("injected");
    failure.mockRestore();
    await reconcile(); expect(store.get("owner")!.unreadCount).toBe(2);
    store.close(); store = SessionStore.load(join(root, "product.sqlite"), join(root, "index.json"));
    await reconcile(); expect(store.get("owner")!.unreadCount).toBe(2);

    // Explicit production domain boundary: native view fence committed, product
    // view patch not yet written. A new completion AND its real SessionStore patch
    // win in that gap. Finishing Viewed must preserve their three unread replies.
    const view = await beginNativeView(engine, chat.id, store, "owner", 10000);
    const raced = await (await opened.runtime.conversation("owner")).commit(async tx => (await tx.appendEntry(chat.id, { kind: "test.completion-evidence", data: { afterFence: true } })).id, bg);
    await engine.commit(tx => recordCompletion(tx, chat.id, { answer: raced, startedAt: 30000, replies: 3 }, 10000), bg);
    await reconcile(); expect(store.get("owner")!.unreadCount).toBe(5);
    await finishNativeView(engine, chat.id, store, "owner", view!);
    expect(store.get("owner")!.unreadCount).toBe(3);
    expect(store.get("owner")!.firstUnreadAt).toBe(30000);
    await reconcile(); expect(store.get("owner")!.unreadCount).toBe(3);

    const superseded = await beginNativeView(engine, chat.id, store, "owner", 10000);
    const cancelledView = new AbortController();
    const unreadAt = store.get("owner")!.lastCompletedAt! - 1;
    cancelledView.abort(); // service action fence, including a timestamp no-op
    store.patch("owner", { lastViewedAt: unreadAt }); // actual mark-unread domain write
    await finishNativeView(engine, chat.id, store, "owner", superseded!, cancelledView.signal);
    expect(store.get("owner")!.lastViewedAt).toBe(unreadAt);
    expect(store.get("owner")!.unreadCount).toBe(3);
  } finally { store.close(); await opened.close(); await rm(root, { recursive: true, force: true }); }
}, 180000);

it("does not manufacture exact unread counts from an already-truncated legacy window", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-completion-legacy-gap-"));
  const models = createModels(); models.setProvider(fauxProvider({ tokensPerSecond: Infinity }).provider);
  const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") }, { models, extensions: [], policy: () => ({ kind: "allow", revision: "test" }) });
  const store = SessionStore.load(join(root, "product.sqlite"), join(root, "index.json"));
  try {
    const chat = await opened.runtime.create("owner");
    store.upsert({ id: "owner", kind: "chat", title: "Owner", sessionFile: "", createdAt: 1, updatedAt: 1 });
    // Explicit legacy-migration fixture, not an end-to-end generation claim.
    for (let i = 0; i < 1000; i++) {
      const answer = await chat.commit(async tx => (await tx.appendEntry(chat.id, { kind: "test.old-answer", data: { i } })).id, bg);
      await chat.commit(async tx => { (await tx.doc(ProductEvents, chat.id)).events.push({ answer, at: 100 + i, startedAt: 10 + i, replies: 1 }); }, bg);
    }
    await chat.commit(tx => migrateCompletions(tx, chat.id), bg);
    for await (const page of completionPages(opened.runtime.engine, chat.id, 0)) applyCompletionPage(store, "owner", page);
    expect(store.get("owner")!.lastCompletedAt).toBe(1099);
    expect(store.get("owner")!.unreadCount).toBeUndefined();
    // Explicit old-product fixture: every retained event is already reconciled,
    // but the old bounded implementation left an unjustified precise count.
    store.patch("owner", { unreadCount: 1000, firstUnreadAt: 10 });
    expect((await completionPages(opened.runtime.engine, chat.id, 1099).next()).done).toBe(true);
    const head = await opened.runtime.engine.snapshot(CompletionHead, chat.id, bg);
    expect(applyCompletionGap(store, "owner", head?.unknownBefore)).toBe(true);
    expect(store.get("owner")!.lastCompletedAt).toBe(1099);
    expect(store.get("owner")!.unreadCount).toBeUndefined();
    expect(store.get("owner")!.firstUnreadAt).toBeUndefined();
    await markNativeViewed(opened.runtime.engine, chat.id, store, "owner", 2000);
    expect(store.get("owner")!.lastViewedAt).toBe(2000);
  } finally { store.close(); await opened.close(); await rm(root, { recursive: true, force: true }); }
}, 180000);
