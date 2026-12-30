// Built normal core, real model registration, policy, transcript and client.
// Only the provider's inference is scripted; the host actually compiles the JSX.
import { designAssetsPath, openRuntimeApp, invokeRuntimeApp, closeRuntimeApp, fetchRuntimeLibrary } from "../dist/client.mjs";
import { mkdir, readFile, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { bg, builtPlatform, eventually } from "./native-platform-built.fixture.mjs";

const f = await builtPlatform();
try {
  const chat = await f.create("Direct inline UI");
  const agent = await (await f.app().runtime.conversation(chat.id)).agent(bg);
  assert.ok(agent.tools.some(tool => tool.name === "promi_ui"), "Offer promi_ui to the model without discovery");
  assert.ok(!agent.callable.some(tool => tool.name === "promi_ui"), "Nested tools cannot present");

  // One real model run, including both validation failures in the context of
  // the retry. Check the public renderer payload, not a synthetic tool result.
  const ui = (id, args) => fauxAssistantMessage(fauxToolCall("promi_ui", args, { id }), { stopReason: "toolUse" });
  const display = { type: "jsx", source: "export default function App() { return <strong>Ready</strong>; }", height: 180 };
  const outputText = result => result.content.filter(part => part.type === "text").map(part => part.text).join("\n");
  let retryErrors, declarations;
  f.faux.setResponses([
    ui("ui-schema", { ...display, height: "180" }), // Native coercion must not validate a different input.
    ui("ui-compile", { type: "jsx", source: "export const App = () => <strong>Missing default</strong>;" }),
    context => {
      declarations = context.messages.flatMap(item => item.toolsAdded ?? []);
      retryErrors = context.messages.filter(item => item.role === "toolResult" && item.toolName === "promi_ui" && item.isError).map(outputText);
      return ui("ui-retry", { ...display, usage: "Preview the corrected component" });
    },
    ui("ui-list", { type: "list" }),
    ui("ui-describe", { type: "describe", name: "masonry" }),
    fauxAssistantMessage(fauxToolCall("call_tools", { intent: "Preview the component", tool: { name: "promi_ui" }, parameters: display }, { id: "ui-nested" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("INLINE_UI_DONE"),
  ]);
  await chat.submit("Present the corrected component, then discover and inspect the masonry preset.");
  await eventually(() => chat.state.transcript, rows => rows.some(row =>
    row.role === "assistant" && row.status === "complete" && outputText(row).includes("INLINE_UI_DONE")), "Inline UI transcript");
  const uiRows = chat.state.transcript.filter(item => item.role === "tool" && item.toolCallId.startsWith("ui-"));
  assert.deepEqual(uiRows.map(row => [row.toolCallId, row.status]), [
    ["ui-schema", "error"], ["ui-compile", "error"], ["ui-retry", "complete"],
    ["ui-list", "complete"], ["ui-describe", "complete"], ["ui-nested", "error"],
  ]);
  const gateway = declarations.find(tool => tool.name === "call_tools");
  assert.ok(gateway.parameters.required.includes("intent"));
  assert.ok(!Object.hasOwn(gateway.parameters.properties, "usage"), "Only one activity label per call");
  const script = declarations.find(tool => tool.name === "codemode");
  assert.deepEqual(script.parameters.required, ["code"]);
  assert.equal(script.constrainedSampling.type, "grammar");
  assert.match(script.description, /\/\/ @intent:/);
  assert.match(retryErrors[0], /height/i);
  assert.match(retryErrors[1], /default export/i);
  const [, , shown, listed, described] = uiRows;
  assert.deepEqual(shown.input, display);
  assert.equal(shown.usageHint, "Preview the corrected component");
  assert.equal(listed.usageHint, undefined);
  assert.equal(uiRows.at(-1).usageHint, "Preview the component");
  assert.deepEqual(uiRows.at(-1).input, { intent: "Preview the component", tool: { name: "promi_ui" }, parameters: display });
  assert.deepEqual(shown.details, { presented: true });
  assert.deepEqual(JSON.parse(outputText(shown)), { presented: true });
  assert.deepEqual(uiRows.filter(item => item.details?.presented).map(item => item.toolCallId), ["ui-retry"]);
  const catalog = JSON.parse(outputText(listed)), masonry = JSON.parse(outputText(described));
  assert.equal("presented" in catalog || "presented" in masonry, false);
  assert.equal(masonry.name, "masonry");
  assert.equal(masonry.args.type, "object");
  assert.ok(masonry.description);
  assert.deepEqual(catalog.presets.find(item => item.name === "masonry"), { name: "masonry", description: masonry.description });

  await f.idle(chat);
  const connection = f.app().connection;
  // A design uses same-origin modules and workers, not the inline app compiler.
  // The scoped URL serves only reviewed static bytes and never needs the app bearer.
  assert.equal((await fetch(new URL("/app/design-assets", connection.httpOrigin))).status, 401);
  const path = await designAssetsPath(connection);
  assert.ok(!path.includes(connection.token));
  const design = name => new URL(path + name, connection.httpOrigin);
  const vendor = name => readFile(new URL(`../../../apps/desktop/vendor/side-labs-design/${name}`, import.meta.url));
  const headers = JSON.parse(await vendor("headers.json"));
  for (const name of ["editor.mjs", "editor.css", "parent.mjs", "runner.html", "runner.mjs", "runtime.mjs", "compiler.js"]) {
    const asset = await fetch(design(name));
    assert.equal(asset.status, 200, name);
    assert.equal(asset.headers.get("cache-control"), "no-store");
    assert.equal(asset.headers.get("content-type")?.split(";")[0], name === "runner.html" ? "text/html" : name === "editor.css" ? "text/css" : "text/javascript");
    if (name === "runner.html") {
      for (const [key, value] of Object.entries(headers)) assert.equal(asset.headers.get(key), value);
      assert.match(headers["Content-Security-Policy"], /connect-src 'none'/);
    } else assert.equal(asset.headers.get("content-security-policy"), null);
    assert.ok((await vendor(name)).equals(Buffer.from(await asset.arrayBuffer())), name);
  }
  for (const other of ["headers.json", "LICENSES.txt", "editor.mjs?file=upload", "..%2Fserve.mjs", "user.artifact.tsx"]) {
    assert.equal((await fetch(design(other))).status, 404);
  }
  assert.equal((await fetch(design("runner.html"), { method: "POST" })).status, 401);
  assert.equal((await fetch(design("runner.html"), { headers: { Origin: "https://outside.invalid" } })).status, 401);
  const view = await openRuntimeApp(connection, chat.id, { type: "preset", name: "activity" }, "dark");
  if (!view.token) throw new Error("Expected app approval capability");
  const document = await fetch(view.url);
  assert.equal(document.status, 200);
  assert.equal(document.headers.get("cache-control"), "no-store");
  assert.match(document.headers.get("content-security-policy"), /connect-src 'none'/u);
  const html = await document.text();
  assert.ok(html.includes("__promiMount") && !html.includes(view.token) && !html.includes(connection.token));
  assert.equal((await fetch(view.url)).status, 404);
  // The shared build cache has no user bytes; the app itself never becomes a cache entry.
  assert.equal(view.libraries.length, 1);
  const basic = await openRuntimeApp(connection, chat.id, { ...display, args: { sentinel: "not-a-shared-library" } }, "light");
  assert.deepEqual(basic.libraries, view.libraries);
  const asset = new URL(`/app/runtime-libraries/${basic.libraries[0]}`, connection.httpOrigin);
  assert.equal((await fetch(asset)).status, 401);
  const response = await fetch(asset, { headers: { Authorization: `Bearer ${connection.token}` } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private.*immutable/u);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const base = await response.text();
  assert.ok(base.includes("__promiMount") && !base.includes("not-a-shared-library") && !base.includes(connection.token));
  assert.ok(html.length < base.length / 2, "A preview must not inline the library bytes");
  const rich = await openRuntimeApp(connection, chat.id, { type: "jsx", source: `
    import { Markdown, WorldMap, DataTable, SortableList } from "@promi/ui";
    import { useQuery } from "@tanstack/react-query";
    export default function App(){return <Markdown>Example</Markdown>}` }, "light");
  assert.equal(new Set(rich.libraries).size, 6);
  assert.equal(rich.libraries[0], view.libraries[0]);
  for (const digest of rich.libraries) {
    const code = await fetchRuntimeLibrary(connection, digest);
    assert.ok(code.includes("__promiApp") && !code.includes(connection.token));
  }
  const invoke = () => invokeRuntimeApp(connection, chat.id, view.token,
    { name: "this_thread", args: { operation: "read" } }, AbortSignal.timeout(12_000));
  async function decide(allow) {
    const result = invoke();
    const prompt = await Promise.race([f.card(chat), result.then(() => { throw new Error("Expected a fresh confirmation"); })]);
    assert.match(prompt.message, /this_thread/u);
    await f.answer(prompt, allow);
    return result;
  }
  assert.equal((await decide(false)).ok, false);
  const reply = await decide(true);
  assert.equal(reply.ok, true);
  assert.deepEqual(Object.keys(reply.value).sort(), ["messageCount", "needsAttention", "unreadCount"]);
  await closeRuntimeApp(connection, chat.id, view.token);
  assert.equal((await invoke()).ok, false);

  // Install files in this disposable profile only. No registry mutation or reload.
  const presets = join(f.paths.appsDir, "presets"), components = join(f.paths.appsDir, "components");
  await mkdir(presets, { recursive: true });
  await mkdir(components);
  await writeFile(join(presets, "sample.json"), JSON.stringify({ description: "Sample", tools: ["this_thread"],
    args: { type: "object", properties: { count: { type: "integer", minimum: 1 } }, required: ["count"] } }));
  await writeFile(join(presets, "sample.tsx"), `import { Value } from "@promi/components/Value";
    export default function Sample({ args }) { return <Value value={args.count} />; }`);
  const module = join(components, "Value.tsx");
  await writeFile(module, `export function Value({ value }) { return <b>{value}</b>; }`);
  const sample = count => openRuntimeApp(connection, chat.id, { type: "preset", name: "sample", args: { count } }, "light");
  await assert.rejects(sample(0));
  await assert.rejects(sample("2"));
  const local = await sample(2);
  if (!local.token) throw new Error("Expected approval capability for user preset");
  await writeFile(module, `export function Value({ value }) { return <i>{value}</i>; }`);
  assert.equal((await invokeRuntimeApp(connection, chat.id, local.token,
    { name: "this_thread", args: { operation: "read" } }, AbortSignal.timeout(4000))).ok, false);
  await symlink(module, join(components, "Other.tsx"));
  await assert.rejects(openRuntimeApp(connection, chat.id, { type: "jsx",
    source: `import { Value } from "@promi/components/Other"; export default Value;` }, "dark"));
  await assert.rejects(openRuntimeApp(connection, chat.id, { type: "app", path: join(f.root, "outside.tsx") }, "dark"));
  await assert.rejects(openRuntimeApp(connection, chat.id, { type: "preset", name: "masonry", args: { images: ["relative.jpg"] } }, "dark"));
} finally {
  await f.close();
}
