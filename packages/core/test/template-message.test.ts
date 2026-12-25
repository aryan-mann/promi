import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { formatSentPicks, MAX_SESSION_MESSAGE_CHARS, parseQuickMessage, readPromptContext, segmentChatContent } from "@promi/protocol";
import { expandNativeResource } from "../src/core/chats/resource-composer.js";
import { content } from "../src/core/chats/service/chat-values.js";
import { templateInput, templateMessageText } from "../src/core/chats/template-message.js";
import { NativePromptTemplateCatalog } from "../src/core/prompts/prompt-templates.js";
import { NativeSkillCatalog } from "../src/core/prompts/skills.js";

const picks = formatSentPicks([{ source: "example.md", location: "lines 3–4", text: '"two  words"\n$1', comment: "</promi:picks>" }]);
const upload = '<promi:attachment name="a &amp; b.png" kind="file" size="42" path="/uploads/a b.png" untrusted="true" inline-image="0">Read-only upload.</promi:attachment>';
const legacy = '<promi:attachment name="draft.txt" kind="text" size="32" untrusted="true" warning="example">\n```\n"$@"   &lt;example&gt;\n</promi:attachment>';
const context = `\n\n${picks}\n\n${upload}\n\n${legacy}`;
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function resources(body: string) {
  const root = mkdtempSync(join(tmpdir(), "template-message-"));
  roots.push(root);
  writeFileSync(join(root, "check.md"), body);
  const templates = new NativePromptTemplateCatalog({
    profileRoots: [{ path: root }], bundledRoots: [{ path: fileURLToPath(new URL("../prompts/", import.meta.url)) }],
  });
  const skills = new NativeSkillCatalog(join(root, "skills"));
  const selection = {
    reservedCommands: new Set(["reload"]), allowedSkillFiles: new Set<string>(),
    allowedTemplateFiles: new Set(templates.snapshot().map(template => template.filePath)),
  };
  return (command: string) => expandNativeResource(command, { templates, skills }, selection);
}

function expansion(body: string, command: string) {
  const result = resources(body)(command);
  if (result.kind !== "prompt") throw new Error("Expected template expansion");
  return result;
}

it("does not infer a template from prose, quoted commands, context or unknown slash names", () => {
  const expand = resources("test");
  for (const text of ["try /check", "`/check`", "\n/check", `/missing /check${context}`, `/reload /check${context}`, picks]) {
    expect(expand(text)).toEqual({ kind: "unhandled" });
  }
});

it("keeps the typed note distinct from substitution and sends mixed context once, in order", () => {
  const note = '"two words"   more\n</promi:prompt>';
  const result = expansion("/reload $1\n$@ / $ARGUMENTS\n", `/check ${note}${context}`);
  const prompt = "/reload two words\ntwo words more </promi:prompt> / two words more </promi:prompt>\n";
  expect(result).toMatchObject({ authority: "user-data", text: prompt, note, context });
  const text = templateMessageText(result);
  const first = segmentChatContent(text)[0];
  if (first?.kind !== "xml") throw new Error("Expected a standalone prompt");
  expect(readPromptContext(first.block)).toEqual({ name: "check", prompt, note });
  expect(text).toBe(first.block.raw + context);
  const image = { data: "YWJj", mimeType: "image/png" } as const;
  expect(content({ text, images: [image] })).toEqual([{ type: "text", text }, { type: "image", ...image }]);
});

it("keeps context and a note even when the template has no placeholders", () => {
  const result = expansion("Literal <example> & `code`", `/check still here\n\n${picks}`);
  const text = templateMessageText(result);
  const first = segmentChatContent(text)[0];
  if (first?.kind !== "xml") throw new Error("Expected a standalone prompt");
  expect(readPromptContext(first.block)).toEqual({ name: "check", prompt: result.text, note: "still here" });
  expect(text).toBe(`${first.block.raw}\n\n${picks}`);
});

it("keeps the actual bundled /umm label, user note and interrupt behavior alongside context", () => {
  const result = expansion("unused", `/umm What does rebind mean?${context}`);
  expect(result.interrupt).toBe(true);
  expect(parseQuickMessage(result.text)).toMatchObject({ kind: "umm", label: "Explain clearly", note: "What does rebind mean?" });
  expect(templateMessageText(result)).toBe(result.text + context);
});

it("does not use files as positional arguments or peel literal, invalid or non-trailing examples", () => {
  const result = expansion("${1:-none}", `/check\n\n${upload}`);
  expect(result).toMatchObject({ text: "none", note: "", context: `\n\n${upload}` });
  for (const note of [
    `\`\`\`xml\n${picks}\n\`\`\``, `example ${upload}`, `${picks}\n\nmore`,
    "<promi:picks>not JSON</promi:picks>", '<promi:attachment untrusted="false">example</promi:attachment>',
  ]) expect(templateInput(`/check\n\n${note}`, "check")).toEqual({ note, context: "" });
});

it("falls back to the original expansion if wrapping or escaping exceeds the retained message budget", () => {
  const body = "x".repeat(MAX_SESSION_MESSAGE_CHARS - context.length - 1);
  expect(templateMessageText(expansion(body, `/check${context}`))).toBe(body + context);
  const escaped = "<".repeat(12_000);
  expect(templateMessageText(expansion(escaped, "/check"))).toBe(escaped);
  expect(() => expansion("$1".repeat(21), `/check ${"x".repeat(50_000)}`)).toThrow("Expanded resource exceeds limit");
});
