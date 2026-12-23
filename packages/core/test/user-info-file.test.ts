import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readUserInfoFile, writeUserInfoFile } from "../src/core/prompts/user-info-file.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function scratchFile(): string {
  const directory = mkdtempSync(join(tmpdir(), "prom-user-info-file-"));
  temporaryDirectories.push(directory);
  return join(directory, "user-info.md");
}

describe("editable user information", () => {
  it("uses the generated fallback until the user saves the file", () => {
    const path = scratchFile();
    const initial = readUserInfoFile(path, "# User info\n");

    const saved = writeUserInfoFile(path, "# Preferences\n\nBe concise.\n", initial.revision, "# User info\n");

    expect(saved.content).toBe("# Preferences\n\nBe concise.\n");
    expect(saved.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(path, "utf8")).toBe(saved.content);
  });

  it("refuses to overwrite a change made after the editor loaded", () => {
    const path = scratchFile();
    writeFileSync(path, "First\n");
    const initial = readUserInfoFile(path, "");
    writeFileSync(path, "Changed elsewhere\n");

    expect(() => writeUserInfoFile(path, "My draft\n", initial.revision, "")).toThrow(
      "Your preferences changed elsewhere",
    );
    expect(readFileSync(path, "utf8")).toBe("Changed elsewhere\n");
  });
});
