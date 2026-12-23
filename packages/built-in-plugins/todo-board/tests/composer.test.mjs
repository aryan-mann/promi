// DATA/pure completion only. NOT native host registration or page-approval integration.
import assert from "node:assert/strict";
import { test } from "node:test";
import { autocomplete } from "../com.promi/tools/composer.mjs";
test("preserves delegation, partial hints, queries, cancellation arguments and insertion spacing", async () => {
  const options = { signal: new AbortController().signal };
  const calls = [];
  const base = {
    shouldTriggerFileCompletion() { return this === base; },
    async getSuggestions(...args) { calls.push(args); return { prefix: args[0][0].slice(0, args[2]), items: [{ value: "file", label: "file" }] }; },
    applyCompletion(...args) { return { delegated: args }; },
  };
  const queries = [];
  const provider = autocomplete(base, query => { queries.push(query); return [{ value: "@todo#12", label: "@todo#12", description: "ship it" }]; });
  assert.equal(provider.shouldTriggerFileCompletion(), true);
  assert.equal((await provider.getSuggestions(["@file"], 0, 5, options)).items[0].value, "file");
  assert.equal(calls[0][3], options);
  assert.equal((await provider.getSuggestions(["@tod"], 0, 4, options)).items[0].value, "@todo#");
  assert.equal((await provider.getSuggestions(["@todo"], 0, 5, options)).items[0].value, "@todo#12");
  await provider.getSuggestions(["@todo#ship"], 0, 10, options);
  assert.deepEqual(queries, ["", "ship"]);
  assert.deepEqual(provider.applyCompletion(["@todo"], 0, 5, { value: "@todo#12" }, "@todo"), { lines: ["@todo#12 "], cursorLine: 0, cursorCol: 9 });
  assert.deepEqual(provider.applyCompletion(["@todo next"], 0, 5, { value: "@todo#12" }, "@todo"), { lines: ["@todo#12 next"], cursorLine: 0, cursorCol: 8 });
  assert.deepEqual(provider.applyCompletion(["@tod"], 0, 4, { value: "@todo#" }, "@tod"), { lines: ["@todo#"], cursorLine: 0, cursorCol: 6 });
  assert.ok(provider.applyCompletion([], 0, 0, { value: "file" }, "").delegated);
});
test("completion failure is local, not a fallback to a different store", async () => {
  const provider = autocomplete({ async getSuggestions() { throw new Error("not ours"); } }, () => { throw new Error("board unreadable"); });
  assert.equal(await provider.getSuggestions(["@todo"], 0, 5), null);
});
