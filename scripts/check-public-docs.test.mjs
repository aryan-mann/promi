import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkPublicDocs } from "./check-public-docs.mjs";

test("public guide links resolve locally without fetching remote URLs", () => {
  const root = mkdtempSync(join(tmpdir(), "promi-doc-links-"));
  try {
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs/a file.md"), "# Target");
    writeFileSync(join(root, "README.md"), [
      "[valid](docs/a%20file.md#heading)", "[web](https://example.invalid)",
      "[mail](mailto:maintainer@example.invalid)", "[anchor](#local)",
      "```md", "[example](missing.md)", "```",
    ].join("\n"));
    assert.deepEqual(checkPublicDocs(root, ["README.md"]), []);
    writeFileSync(join(root, "README.md"), "[bad](missing.md) [escape](../outside.md) [absolute](/tmp/private.md)");
    assert.deepEqual(checkPublicDocs(root, ["README.md"]).map(f => f.reason),
      ["missing target", "outside repository", "absolute local path"]);
    symlinkSync(tmpdir(), join(root, "outside"));
    writeFileSync(join(root, "README.md"), "[symlink](outside)");
    assert.equal(checkPublicDocs(root, ["README.md"])[0].reason, "outside repository");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
