# Tools

A tool is something Promi can do that it could not before: keep a list in a file, call a web API,
convert or check files, compute a report. The model decides when to call it, from its name and
description.

**Good for:** actions on files, calls to a service, calculations, anything the model should do the
same way every time.
**Ask Promi:** "Build a plugin with a tool that keeps a reading list in this folder."

## How to add one

In the plugin's `com.promi/entry.mjs` ([code basics](promi://plugins/code.md)):

```js
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineExtension, defineTool } from "@promi/runtime/plugins";
import { schema } from "@promi/runtime/native";

export default host => {
  const file = () => join(String(host.settings().folder), "reading-list.json");
  const load = () => existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : [];
  const save = items => { // never leave a half-written file
    writeFileSync(`${file()}.tmp`, `${JSON.stringify(items, null, 2)}\n`);
    renameSync(`${file()}.tmp`, file());
  };
  return defineExtension({
    name: "plugin.reading-list",
    tools: [defineTool({
      name: "reading_list_add",
      description: "Add a book or article to the reading list.",
      parameters: schema.obj({ title: schema.str({ minLength: 1, maxLength: 200 }) }),
      executionMode: "sequential",
      replay: "unsafe",
      async execute(input, _api, context) {
        context.abortSignal?.throwIfAborted();
        const items = [...load(), input.title];
        save(items);
        return { output: [{ type: "text", text: `Added "${input.title}" (${items.length} items)` }], structuredOutput: { items } };
      },
    })],
  });
};
```

- **Name** tools `<plugin>_<verb>` in lower case with underscores. Tool names are stable identity:
  renaming one breaks settings and policies that refer to it.
- **Description**: what it does and when to use it, in one or two sentences. Add a
  [skill](promi://plugins/skills.md) for longer guidance.
- **Parameters**: a `schema` object with bounds on every field (lengths, ranges, enums).
- **`executionMode: "sequential"`** for a tool that changes files or state; calls in one reply
  otherwise run in parallel. Write files atomically as above.
- **`replay`**: `"safe"` only when running the call twice is harmless (a pure read or calculation);
  otherwise `"unsafe"`, so an interrupted call is never repeated on its own.
- **Results**: `output` is what the model reads; keep it short, and for large output write a file
  and say where it is. `structuredOutput` is the data code-mode scripts receive. Throw an `Error`
  to report a failure.
- **Cancellation**: check `context.abortSignal` and pass it to `fetch` and other long work.

## Only for some models

If a tool only works with some chat models (for example it relies on a provider's own URL
reading), register a filter once inside the plugin factory. Chats on other models don't get the tool:

```js
import { defineExtension, registerToolModelFilters } from "@promi/runtime/plugins";

export default host => {
  registerToolModelFilters(host, {
    example_read_page: model => model.provider === "google" || model.api === "google-generative-ai",
  });
  return defineExtension({ name: "plugin.example", tools: [/* example_read_page, ... */] });
};
```

The filter gets `{ provider, api, id, baseUrl }`, must be quick, and only applies to this plugin's
own tools. Returning anything but `true`, or throwing, hides the tool. Tools without a filter work
with every model.

## Using a model the person chose

A tool that calls a model picked in its own settings (say, a dedicated search model) should first
call `await authorizeModel(host, api, { provider, id }, context)` from `@promi/runtime/plugins`. It
throws unless the person has turned that model on in Promi, and the call stops if they turn it off.
Use `api.models` for the call itself; never ask for the provider's key.

## Calling a service with the person's key

Use `credentialFetch` (a `fetch` that Promi adds the key to) and `credentialStatus`: the plugin
never sees the key, and the key goes only to hosts it allows.
See [plugin API keys](promi://plugins/credentials.md).

## How the model finds it

Plugin tools are offered like Promi's other tools: shown in full (Direct), listed by name (Pinned),
or found through tool search. The plugin's `com.promi` block can ask for
`"tools": { "direct": ["reading_list_add"] }` or `"pinned"` for tools that should always be visible.
Every call passes the user's tool policies.

## Related

- Show the tool's file to the user with a [chat panel](promi://plugins/panels.md) and its `tools` link.
- Let the user choose the folder or limits with [settings](promi://plugins/settings.md).
