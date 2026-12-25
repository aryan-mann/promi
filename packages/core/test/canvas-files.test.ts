import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppPaths, requiredDirectories } from "@promi/config";
import { MAX_CANVAS_FILE_PREVIEW_BYTES, MAX_CANVAS_TABLE_FILE_BYTES } from "@promi/protocol";
import { afterEach, describe, expect, it } from "vitest";

import {
  deleteCanvasEntry,
  listCanvasFiles,
  readCanvasFile,
  renameCanvasEntry,
  resolveCanvasEntry,
  patchCanvasFile,
  writeCanvasFile,
} from "../src/features/canvas/files.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";

describe("canvas files", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it("pages through a large folder without skipping or repeating names", () => {
    const { paths, policy } = setup();
    const folder = join(paths.workspaceDir, "many");
    mkdirSync(folder, { recursive: true });
    const names = Array.from({ length: 503 }, (_, i) => String(i).padStart(3, "0"));
    for (const name of names) writeFileSync(join(folder, name), "");
    const first = listCanvasFiles(policy, folder);
    const second = listCanvasFiles(policy, folder, undefined, first.entries.length);
    expect(first.truncated).toBe(true);
    expect(second.truncated).toBe(false);
    expect([...first.entries, ...second.entries].map((entry) => entry.name)).toEqual(names);
  });

  function setup() {
    const home = mkdtempSync(join(tmpdir(), "prom-canvas-files-"));
    roots.push(home);
    const paths = createAppPaths({ home, env: {} });
    // This listing fixture owns optional resource folders explicitly; app startup
    // must not materialize externally managed discovery roots merely to list them.
    for (const directory of [...requiredDirectories(paths), paths.sharedSkillsDir, paths.sharedPromptsDir]) mkdirSync(directory, { recursive: true });
    const trusted = new TrustedDirectories(paths);
    return {
      home,
      paths,
      trusted,
      policy: trusted.policy("chat-1", () => []),
    };
  }

  it("lists readable roots and lazily sorted directory entries", () => {
    const { paths, policy } = setup();
    mkdirSync(join(paths.workspaceDir, "folder"));
    writeFileSync(join(paths.workspaceDir, "zeta.txt"), "zeta");
    writeFileSync(join(paths.workspaceDir, "Alpha.txt"), "alpha");

    expect(listCanvasFiles(policy)).toEqual({
      path: null,
      entries: [
        { name: "workspace", path: realpathSync(paths.workspaceDir), kind: "directory" },
        { name: "artifacts", path: realpathSync(paths.artifactsDir), kind: "directory" },
        { name: "state", path: realpathSync(paths.stateDir), kind: "directory" },
        { name: "skills", path: realpathSync(paths.skillsDir), kind: "directory" },
        {
          name: "instances",
          path: realpathSync(paths.runtimeInstancesDir),
          kind: "directory",
        },
      ],
      truncated: false,
    });
    const virtualRoot = listCanvasFiles(policy, undefined, [paths.sharedAgentsDir]);
    expect(virtualRoot.path).toBe(realpathSync(paths.sharedAgentsDir));
    expect(virtualRoot.entries.map((entry) => entry.name)).toEqual([
      "artifacts",
      "prompts",
      "skills",
      "workspace",
    ]);
    const entries = listCanvasFiles(policy, paths.workspaceDir).entries;
    expect(entries.map((entry) => entry.name)).toEqual([
      "folder",
      "tasks",
      "Alpha.txt",
      "zeta.txt",
    ]);
    expect(resolveCanvasEntry(policy, join(paths.workspaceDir, "folder"))).toMatchObject({
      name: "folder",
      kind: "directory",
    });
    expect(resolveCanvasEntry(policy, join(paths.workspaceDir, "Alpha.txt"))).toMatchObject({
      name: "Alpha.txt",
      kind: "file",
      size: 5,
    });
    expect(() => resolveCanvasEntry(policy, join(paths.workspaceDir, "missing", "file.txt")))
      .toThrow("Nothing exists at this path.");
    expect(entries).toEqual(
      expect.arrayContaining([
        { name: "folder", path: realpathSync(join(paths.workspaceDir, "folder")), kind: "directory" },
        { name: "Alpha.txt", path: realpathSync(join(paths.workspaceDir, "Alpha.txt")), kind: "file", size: 5 },
        { name: "zeta.txt", path: realpathSync(join(paths.workspaceDir, "zeta.txt")), kind: "file", size: 4 },
      ]),
    );
  });

  it("accepts home-relative folder and file paths", () => {
    const { home, policy } = setup();
    const discovery = join(home, ".well-known", "promi");
    mkdirSync(discovery, { recursive: true });
    writeFileSync(join(discovery, "plugin.json"), "{}");

    expect(listCanvasFiles(policy, "~/.well-known/promi")).toMatchObject({
      path: realpathSync(discovery),
      entries: [{ name: "plugin.json", kind: "file" }],
    });
    expect(listCanvasFiles(policy, "  ~/.well-known/promi  ").path).toBe(realpathSync(discovery));
    expect(resolveCanvasEntry(policy, "~/.well-known/promi/plugin.json")).toMatchObject({
      path: realpathSync(join(discovery, "plugin.json")),
      kind: "file",
    });
    expect(policy.resolveTrustedPath("~/.well-known/promi")).toBe(realpathSync(discovery));
  });

  it("renames and recursively deletes writable entries but protects top-level roots", () => {
    const { paths, policy } = setup();
    const directory = join(paths.workspaceDir, "drafts");
    const file = join(directory, "notes.txt");
    mkdirSync(directory);
    writeFileSync(file, "notes");

    expect(() => renameCanvasEntry(policy, file, "../escape.txt")).toThrow(/Invalid file name/);
    writeFileSync(join(directory, "existing.txt"), "existing");
    expect(() => renameCanvasEntry(policy, file, "existing.txt")).toThrow(/already exists/);

    const renamedFile = renameCanvasEntry(policy, file, "plan.txt");
    expect(renamedFile).toMatchObject({ name: "plan.txt", kind: "file", size: 5 });
    expect(existsSync(file)).toBe(false);

    const renamedDirectory = renameCanvasEntry(policy, directory, "plans");
    expect(renamedDirectory).toMatchObject({ name: "plans", kind: "directory" });
    expect(existsSync(join(paths.workspaceDir, "plans", "plan.txt"))).toBe(true);

    deleteCanvasEntry(policy, renamedDirectory.path);
    expect(existsSync(renamedDirectory.path)).toBe(false);
    expect(() => renameCanvasEntry(policy, paths.workspaceDir, "elsewhere")).toThrow(
      /top-level folder/,
    );
    expect(() => deleteCanvasEntry(policy, paths.artifactsDir)).toThrow(/top-level folder/);
  });

  it("classifies supported previews, reads text, and rejects other binary files", () => {
    const { paths, policy } = setup();
    const textPath = join(paths.workspaceDir, "notes.txt");
    const imagePath = join(paths.workspaceDir, "photo.jpg");
    const pdfPath = join(paths.workspaceDir, "report.pdf");
    const svgPath = join(paths.workspaceDir, "diagram.svg");
    const quotedPdfPath = join(paths.workspaceDir, "quoted-pdf.txt");
    const binaryPath = join(paths.workspaceDir, "binary.dat");
    writeFileSync(textPath, "hello canvas");
    writeFileSync(imagePath, Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00]));
    writeFileSync(pdfPath, "%PDF-1.7\n% preview fixture");
    writeFileSync(svgPath, "<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
    writeFileSync(quotedPdfPath, "The PDF header begins with %PDF-1.7.");
    writeFileSync(binaryPath, Buffer.from([1, 0, 2]));

    expect(readCanvasFile(policy, textPath)).toEqual({
      kind: "text",
      name: "notes.txt",
      path: realpathSync(textPath),
      content: "hello canvas",
      size: 12,
      truncated: false,
      writable: true,
      editable: true,
      revision: expect.stringMatching(/^[a-f\d]{64}$/),
    });
    expect(readCanvasFile(policy, imagePath)).toEqual({
      kind: "image",
      name: "photo.jpg",
      path: realpathSync(imagePath),
      contentType: "image/jpeg",
      size: 5,
      writable: true,
      revision: expect.stringMatching(/^[a-f\d]{64}$/),
    });
    expect(readCanvasFile(policy, pdfPath)).toMatchObject({
      kind: "pdf",
      name: "report.pdf",
      path: realpathSync(pdfPath),
      contentType: "application/pdf",
      writable: true,
    });
    expect(readCanvasFile(policy, svgPath)).toMatchObject({
      kind: "text",
      name: "diagram.svg",
      path: realpathSync(svgPath),
      writable: true,
    });
    expect(readCanvasFile(policy, quotedPdfPath)).toMatchObject({
      kind: "text",
      content: "The PDF header begins with %PDF-1.7.",
    });
    expect(() => readCanvasFile(policy, binaryPath)).toThrow("not a text file");
  });

  it("opens bundled promi:// pages read-only, by name or by their real path", () => {
    const { policy } = setup();
    const page = readCanvasFile(policy, "promi://start.md");
    expect(page).toMatchObject({ kind: "text", writable: false });
    expect(page.kind === "text" && page.content).toMatch(/^# Promi product guide/u);
    // The canvas reopens a tab by the resolved path, which is outside every trusted folder.
    expect(readCanvasFile(policy, page.path)).toMatchObject({ kind: "text", path: page.path });
    expect(resolveCanvasEntry(policy, "promi://start.md")).toMatchObject({ kind: "file", path: page.path });
    expect(() => readCanvasFile(policy, "promi://../package.json")).toThrow(/Invalid product documentation path/);
    expect(() => writeCanvasFile(policy, page.path, "edited", page.revision)).toThrow(/outside the trusted|read only/);
  });

  it("opens an explicitly allowed skill file without exposing its package directory", () => {
    const { home, policy } = setup();
    const packageDirectory = join(home, "agent", "git", "provider", "skills", "example");
    const skillPath = join(packageDirectory, "SKILL.md");
    const siblingPath = join(packageDirectory, "secret.txt");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(skillPath, "# Example skill\n");
    writeFileSync(siblingPath, "not part of the skill reference");

    const opened = readCanvasFile(policy, skillPath, [skillPath]);
    expect(opened.kind).toBe("text");
    expect(opened).toMatchObject({
      path: realpathSync(skillPath),
      content: "# Example skill\n",
      writable: false,
    });
    expect(resolveCanvasEntry(policy, skillPath, [skillPath])).toMatchObject({
      path: realpathSync(skillPath),
      kind: "file",
    });
    expect(() => readCanvasFile(policy, siblingPath, [skillPath])).toThrow(/outside the trusted/);
    expect(() => resolveCanvasEntry(policy, siblingPath, [skillPath])).toThrow(/outside the trusted/);
    expect(() => writeCanvasFile(policy, skillPath, "edited", opened.revision)).toThrow(
      /outside the trusted/,
    );
  });

  it("saves writable text files and rejects stale revisions", () => {
    const { paths, policy } = setup();
    const path = join(paths.workspaceDir, "notes.md");
    writeFileSync(path, "# Original\n");
    const opened = readCanvasFile(policy, path);

    const saved = writeCanvasFile(policy, path, "# Edited\n", opened.revision);
    expect(readFileSync(path, "utf8")).toBe("# Edited\n");
    expect(saved.content).toBe("# Edited\n");
    expect(saved.revision).not.toBe(opened.revision);

    writeFileSync(path, "# Changed elsewhere\n");
    expect(() => writeCanvasFile(policy, path, "# Stale edit\n", saved.revision)).toThrow(
      /changed since it was opened/,
    );
  });

  it("saves a table by applying edits to the text as last read", () => {
    const { paths, policy } = setup();
    const path = join(paths.workspaceDir, "people.csv");
    const original = "\uFEFFname,city\r\nAna,Lisbon\r\nBo,Oslo 😀\r\n";
    writeFileSync(path, original);
    const opened = readCanvasFile(policy, path);
    if (opened.kind !== "text") throw new Error("Expected a text file");

    const edited = "\uFEFFname,city\r\nAna,Porto\r\nBo,Oslo 😀\r\nCy,Rome\r\n";
    const edits = [
      { start: original.indexOf("Lisbon"), end: original.indexOf("Lisbon") + 6, text: "Porto" },
      { start: opened.content.length, end: opened.content.length, text: "Cy,Rome\r\n" },
    ];
    const saved = patchCanvasFile(policy, path, edits, opened.revision, edited.length);
    expect(readFileSync(path, "utf8")).toBe(edited);
    const reread = readCanvasFile(policy, path);
    expect(saved).toEqual({
      name: "people.csv",
      path: reread.path,
      size: reread.size,
      writable: true,
      revision: reread.revision,
    });

    // Nothing is written when the edits do not fit the file as it is now.
    const current = readFileSync(path);
    expect(() => patchCanvasFile(policy, path, edits, opened.revision, edited.length)).toThrow(/changed since/);
    expect(() => patchCanvasFile(policy, path, [{ start: 5, end: 6, text: "" }, { start: 1, end: 2, text: "" }], saved.revision, 0))
      .toThrow(/in order/);
    expect(() => patchCanvasFile(policy, path, [{ start: 0, end: 999, text: "" }], saved.revision, 0)).toThrow(/fit the file/);
    expect(() => patchCanvasFile(policy, path, [{ start: 0, end: 1, text: "x" }], saved.revision, 1)).toThrow(/do not match/);
    const emoji = reread.kind === "text" ? reread.content.indexOf("😀") : -1;
    expect(() => patchCanvasFile(policy, path, [{ start: emoji + 1, end: emoji + 2, text: "" }], saved.revision, edited.length - 1))
      .toThrow(/split a character/);
    expect(readFileSync(path)).toEqual(current);
  });

  it("round-trips a byte-order mark, mixed line endings, and Unicode byte for byte", () => {
    const { paths, policy } = setup();
    const path = join(paths.workspaceDir, "exact.md");
    const original = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("# Tïtle 🙂\r\n\r\n- [ ] one\n- [x] two\rend\u00a0", "utf8"),
    ]);
    writeFileSync(path, original);
    const opened = readCanvasFile(policy, path);
    if (opened.kind !== "text") throw new Error("Expected a text file");
    expect(opened.content.startsWith("\uFEFF")).toBe(true);

    const unchanged = writeCanvasFile(policy, path, opened.content, opened.revision);
    expect(readFileSync(path).equals(original)).toBe(true);
    expect(unchanged.revision).toBe(opened.revision);

    const edited = opened.content.replace("- [ ] one", "- [x] one");
    writeCanvasFile(policy, path, edited, unchanged.revision);
    const expected = Buffer.from(original.toString("utf8").replace("- [ ] one", "- [x] one"), "utf8");
    expect(readFileSync(path).equals(expected)).toBe(true);
    expect(readFileSync(path).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
  });

  it("marks files under read-only roots as non-writable", () => {
    const { home, trusted, policy } = setup();
    const directory = join(home, "read-only");
    const path = join(directory, "notes.txt");
    mkdirSync(directory);
    writeFileSync(path, "notes");
    trusted.add(directory, "read");

    const opened = readCanvasFile(policy, path);
    expect(opened.writable).toBe(false);
    expect(() => writeCanvasFile(policy, path, "edited", opened.revision)).toThrow(/read only/);
  });

  it("truncates files over the preview bound without reading them in full", () => {
    const { paths, policy } = setup();
    const path = join(paths.workspaceDir, "large.txt");
    writeFileSync(path, "x".repeat(MAX_CANVAS_FILE_PREVIEW_BYTES + 10));

    const preview = readCanvasFile(policy, path);
    expect(preview.kind).toBe("text");
    if (preview.kind !== "text") throw new Error("Expected a text preview");
    expect(preview.content).toHaveLength(MAX_CANVAS_FILE_PREVIEW_BYTES);
    expect(preview.truncated).toBe(true);
    expect(preview.editable).toBe(false);
    expect(preview.size).toBe(MAX_CANVAS_FILE_PREVIEW_BYTES + 10);
  });

  it("reads multi-megabyte HTML in full but keeps it read only", () => {
    const { paths, policy } = setup();
    const path = join(paths.workspaceDir, "report.html");
    const html = `<!doctype html><script>const data = ${JSON.stringify("x".repeat(3 * 1024 * 1024))};</script>`;
    writeFileSync(path, html);

    const page = readCanvasFile(policy, path);
    if (page.kind !== "text") throw new Error("Expected a text preview");
    expect(page.content).toBe(html);
    expect(page).toMatchObject({ truncated: false, writable: true, editable: false });
    expect(() => writeCanvasFile(policy, path, "<p>edited</p>", page.revision)).toThrow(/larger than 1 MB/);

    writeFileSync(path, "<p>small</p>");
    expect(readCanvasFile(policy, path)).toMatchObject({ editable: true });
  });

  it("reads and saves CSV and TSV tables up to the table limit", () => {
    const { paths, policy } = setup();
    const row = "1,two,three\n";
    const rows = row.repeat(Math.floor((8 * 1024 * 1024) / row.length));
    for (const name of ["large.csv", "large.TSV"]) {
      const path = join(paths.workspaceDir, name);
      writeFileSync(path, `a,b,c\n${rows}`);
      const opened = readCanvasFile(policy, path);
      if (opened.kind !== "text") throw new Error("Expected a text file");
      expect(opened).toMatchObject({ truncated: false, editable: true });

      const edited = `x,y,z\n${rows}`;
      writeCanvasFile(policy, path, edited, opened.revision);
      expect(readFileSync(path, "utf8")).toBe(edited);
    }

    // The same size is still too large to edit as ordinary text.
    const text = join(paths.workspaceDir, "large.txt");
    writeFileSync(text, rows);
    const plain = readCanvasFile(policy, text);
    expect(plain).toMatchObject({ editable: false });
    expect(() => writeCanvasFile(policy, text, "edited", plain.revision)).toThrow(/larger than 1 MB/);
  });

  it("truncates tables over the table limit and rejects saving more than it", () => {
    const { paths, policy } = setup();
    const path = join(paths.workspaceDir, "huge.csv");
    writeFileSync(path, "x".repeat(MAX_CANVAS_TABLE_FILE_BYTES + 10));
    const preview = readCanvasFile(policy, path);
    if (preview.kind !== "text") throw new Error("Expected a text preview");
    expect(preview.content).toHaveLength(MAX_CANVAS_TABLE_FILE_BYTES);
    expect(preview).toMatchObject({ truncated: true, editable: false });

    writeFileSync(path, "a,b\n");
    const small = readCanvasFile(policy, path);
    expect(() => writeCanvasFile(policy, path, "x".repeat(MAX_CANVAS_TABLE_FILE_BYTES + 1), small.revision))
      .toThrow(/larger than 25 MB cannot be saved/);
  });

  it("drops a character cut in half by the preview bound instead of rejecting the file", () => {
    const { paths, policy } = setup();
    const path = join(paths.workspaceDir, "accents.txt");
    // "é" is two bytes, so the bound falls between its bytes.
    writeFileSync(path, `${"x".repeat(MAX_CANVAS_FILE_PREVIEW_BYTES - 1)}é and more`);

    const preview = readCanvasFile(policy, path);
    if (preview.kind !== "text") throw new Error("Expected a text preview");
    expect(preview.truncated).toBe(true);
    expect(preview.content).toBe("x".repeat(MAX_CANVAS_FILE_PREVIEW_BYTES - 1));
  });

  it.skipIf(process.platform === "win32")("omits symlinks that leave readable roots", () => {
    const { home, paths, policy } = setup();
    const outside = join(home, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, join(paths.workspaceDir, "escape"));

    expect(listCanvasFiles(policy, paths.workspaceDir).entries).not.toContainEqual(
      expect.objectContaining({ name: "escape" }),
    );
  });
});
