import { describe, expect, it } from "vitest";
import { createHost, hostNamed, memoryLinkPair, remote, replicatedState, type StateEvent } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { applyImmutable } from "@earendil-works/chord/delta";
import { Type } from "typebox";
import { AttachmentState, ChordStateMirror } from "../src/core/transport/chord-state.js";

const Snapshot = Type.Object({ rows: Type.Array(Type.Object({ text: Type.String() })) });
const View = remote("test.promi.mirror", { version: 1, input: Type.Object({}), host: hostNamed("server"),
  variants: { default: { state: { state: Snapshot }, methods: {} } } });

describe("public Chord snapshot adapter", () => {
  it("hydrates and streams over a real in-memory Chord connection, preserving untouched rows", async () => {
    const source = replicatedState({ rows: [{ text: "stable" }, { text: "start" }] });
    const errors: unknown[] = [];
    const mirror = new ChordStateMirror(source, (error) => errors.push(error));
    const view = new AttachmentState(mirror);
    const server = createHost({ name: "server", self: {}, onError: (error) => errors.push(error) });
    const client = createHost({ name: "client", self: {}, kind: "client", onError: (error) => errors.push(error) });
    server.serve(View, () => ({ variant: "default", state: view }));
    const [a, b] = memoryLinkPair();
    server.accept(a, { principal: {}, kind: "client" });
    client.connect(b, { principal: {} });
    try {
      const ref = await client.get(View, {});
      const stable = ref.state.value.rows[0];
      let changed!: () => void;
      const delivered = new Promise<void>((resolve) => { changed = resolve; });
      const unsubscribe = ref.state.subscribe((value) => { if (value.rows[1]?.text === "start plus") changed(); });
      source.change(BACKGROUND_CONTEXT, (draft) => { draft.rows[1]!.text += " plus"; });
      await delivered;
      expect(ref.state.value.rows[0]).toBe(stable);
      expect(ref.state.value.rows[1]?.text).toBe("start plus");
      view.close();
      source.change(BACKGROUND_CONTEXT, (draft) => { draft.rows[1]!.text = "not authorized"; });
      expect(view.value.rows[1]?.text).toBe("start plus");
      unsubscribe(); ref.release();
      expect(errors).toEqual([]);
    } finally { view.close(); mirror.close(); await client.close(); await server.close(); }
  });

  it("serializes nested source writes without delivering backwards revisions", () => {
    const source = replicatedState({ value: 0 });
    const errors: unknown[] = [];
    const mirror = new ChordStateMirror(source, (error) => errors.push(error));
    const second: number[] = [];
    const late: number[] = [];
    let replica = mirror.value;
    mirror.events((event) => {
      if (event.value.value === 1) {
        source.replace(BACKGROUND_CONTEXT, { value: 2 });
        mirror.subscribe((value) => late.push(value.value));
      }
    });
    mirror.events((event) => {
      replica = event.type === "ops" ? applyImmutable(replica, event.ops) : event.value;
      second.push(replica.value);
    });
    source.replace(BACKGROUND_CONTEXT, { value: 1 });
    expect(second).toEqual([0, 1, 2]);
    expect(late.at(-1)).toBe(2);
    expect(late).toEqual([...new Set(late)].sort());
    expect(errors).toEqual([]);
    mirror.close();
  });

  it("unsubscribes stopped attachments and isolates a failed mirror subscriber", () => {
    const source = replicatedState({ text: "old" });
    const errors: unknown[] = [];
    const mirror = new ChordStateMirror(source, (error) => errors.push(error));
    const stale = new AttachmentState(mirror);
    const events: StateEvent<{ text: string }>[] = [];
    stale.events((event) => events.push(event));
    mirror.events((event) => { if (event.type === "ops") throw new Error("observer failed"); });
    stale.close();
    source.replace(BACKGROUND_CONTEXT, { text: "new" });
    expect(stale.value.text).toBe("old");
    expect(events).toHaveLength(1);
    expect(mirror.value.text).toBe("new");
    expect(errors).toHaveLength(1);
    mirror.close();
  });
});
