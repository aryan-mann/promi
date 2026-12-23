// Built application, native SDK, HTTP Reload and wall clock; the scripted provider is the only substitute.
// A plugin change waits for a running reply to finish WITHOUT turning other work away.
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { builtPlatform, sleep } from "./native-platform-built.fixture.mjs";

const f = await builtPlatform();
try {
  const chat = await f.create("Reply still running");
  // A genuine confirmation keeps this chat's reply running until the person answers.
  f.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("codemode", {
      code: 'console.log(await tools.notify({ to: "new", title: "Never created", content: "No work", autostart: false }));',
    }, { id: "hold-confirmation" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("Operation finished"),
  ]);
  await chat.submit("Ask before opening a thread.");
  const pending = await f.card(chat);

  const metric = async name => (await f.http("/app/performance")).value.metrics.find(row => row.metric === name)?.count ?? 0;
  const factories = await metric("plugin.factory");
  assert.ok(factories > 0, "fixture loaded native plugin code");
  let reloaded = false;
  const reload = f.http("/app/reload", {}).then(result => { reloaded = true; return result; });
  const duplicate = f.http("/app/reload", {});
  await sleep(500);
  assert.equal(reloaded, false, "the plugin change waits while a reply is running");

  // Meanwhile the app keeps taking new work.
  const other = await f.create("Started while plugins were waiting to change");
  assert.ok(other.id);
  assert.equal(reloaded, false, "starting a chat does not force the change through early");

  // Once the reply finishes, the change applies promptly.
  await f.answer(pending, false);
  await f.finish(chat, "codemode");
  const started = Date.now();
  await Promise.all([reload, duplicate]);
  assert.equal(await metric("reload.total"), 1, "overlapping requests share discovery");
  assert.equal(await metric("plugin.factory"), factories, "unchanged native plugins stay loaded");
  assert.ok(Date.now() - started < 10000, "applies soon after the running reply settles");
  assert.equal((await f.client().listSessions()).some(row => row.sessionName === "Never created"), false);
} finally { await f.close(); }
