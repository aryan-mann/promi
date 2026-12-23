import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@promi/runtime/models";
import { acceptance, wait } from "./native-mcp-acceptance-support.mjs";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-text-clock-")));
let fixture;
try {
  fixture = await acceptance(root);
  const chat = await fixture.view();
  const text = "Where is my local clock?";
  const answer = "Local clock received";
  let originalTiming;
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.match(zone, /^Asia\/Kat(h)?mandu$/);
  fixture.faux.setResponses([({ messages }) => {
    const user = messages.findLast(message => message.role === "user");
    const clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true })
      .format(user.timestamp).replace(/\s/gu, "").toLowerCase();
    const [timing, body] = Array.isArray(user.content) ? user.content : [];
    originalTiming = timing?.type === "text" ? timing.text : undefined;
    return fauxAssistantMessage(
      originalTiming === `<promi-timing>${clock}</promi-timing>` && body?.type === "text" && body.text === text
        ? answer : "Expected local clock prefix absent",
    );
  }]);
  // This is the real attached ChatSession.submit used by the browser. Emulate only
  // the availability of its browser clock; do not bypass the Chord submission.
  let sent;
  globalThis.window = {};
  try { sent = chat.submit(text); } finally { delete globalThis.window; }
  await sent;
  const items = await wait(async () => (await fixture.trajectory(chat)).items,
    rows => rows.some(row => row.role === "assistant" && row.status === "complete"), "clock reply");
  assert.ok(items.some(row => row.role === "assistant" && row.content.some(part => part.type === "text" && part.text === answer)));
  const user = items.find(row => row.role === "user");
  assert.ok(user);
  assert.deepEqual(user.content, [{ type: "text", text }]);

  const nextAnswer = "Assistant history stayed plain";
  fixture.faux.setResponses([({ messages }) => {
    const prior = messages.findLast(message => message.role === "assistant");
    const users = messages.filter(message => message.role === "user");
    const first = users.find(message => Array.isArray(message.content) &&
      message.content.some(part => part.type === "text" && part.text === text));
    const current = users.at(-1);
    const firstTiming = Array.isArray(first?.content) ? first.content[0]?.text : undefined;
    const currentTiming = Array.isArray(current?.content) ? current.content[0]?.text : undefined;
    const unchanged = prior?.content.some(part => part.type === "text" && part.text === answer);
    return fauxAssistantMessage(unchanged && firstTiming === originalTiming &&
      currentTiming?.startsWith("<promi-timing>") && !/\b0s since last message/u.test(currentTiming)
      ? nextAnswer : "Unexpected timing in history");
  }]);
  globalThis.window = {};
  try { sent = chat.submit("Check earlier reply."); } finally { delete globalThis.window; }
  await sent;
  const nextItems = await wait(async () => (await fixture.trajectory(chat)).items,
    rows => rows.filter(row => row.role === "assistant" && row.status === "complete").length >= 2, "history timing reply");
  assert.ok(nextItems.some(row => row.role === "assistant" && row.content.some(part => part.type === "text" && part.text === nextAnswer)));
} finally {
  await fixture?.close();
  await rm(root, { recursive: true, force: true });
}
