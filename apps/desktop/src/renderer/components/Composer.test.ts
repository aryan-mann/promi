import { sessionImageSchema, type AppCommand } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  composerActiveCursor,
  composerDisabledPlaceholder,
  composerImagePayload,
  composerMentionQuery,
  costSummaryLabel,
  isSupportedImageType,
  mergeUniqueComposerImages,
  applyComposerImageDraft,
  slashCommandArgumentQuery,
  type ComposerImage,
  slashCommandQuery,
  VOICE_COMMAND,
  withVoiceCommand,
} from "./Composer.js";

describe("composerDisabledPlaceholder", () => {
  it("explains the actual reason the composer is unavailable", () => {
    expect(composerDisabledPlaceholder("opening")).toBe("Opening chat...");
    expect(composerDisabledPlaceholder("reconnecting")).toBe("Reconnecting...");
    expect(composerDisabledPlaceholder("interaction")).toBe("Finish the request above...");
    expect(composerDisabledPlaceholder("submitting")).toBe("Sending...");
    expect(composerDisabledPlaceholder("model")).toBe("Connect or choose a model to send a message");
  });
});

describe("costSummaryLabel", () => {
  it("shows a cache miss cost while active and otherwise the conversation total", () => {
    expect(costSummaryLabel([{ estimatedAdditionalCost: 0.03 }], [{ cost: 0.02 }]))
      .toBe("Cache miss! ($0.03)");
    expect(costSummaryLabel([], [{ cost: 0.02 }, { cost: 0.03 }])).toBe("$0.05");
    expect(costSummaryLabel([], [])).toBeUndefined();
  });
});

describe("slashCommandQuery", () => {
  it("matches only a command token at the start of the draft", () => {
    expect(slashCommandQuery("/")).toBe("");
    expect(slashCommandQuery("/mod")).toBe("mod");
    expect(slashCommandQuery("try /model")).toBeUndefined();
    expect(slashCommandQuery("/model search")).toBeUndefined();
    expect(slashCommandQuery("/model\n")).toBeUndefined();
  });

  it("normalizes the query for case-insensitive matching", () => {
    expect(slashCommandQuery("/COMPACT")).toBe("compact");
  });
});

const commands: AppCommand[] = [
  { name: "north", description: "Manage North", source: "command" },
];

describe("slashCommandArgumentQuery", () => {
  it("extracts the full argument prefix for an active command", () => {
    expect(slashCommandArgumentQuery("/north ", commands)).toEqual({
      command: "north",
      prefix: "",
    });
    expect(slashCommandArgumentQuery("/NORTH lo", commands)).toEqual({
      command: "north",
      prefix: "lo",
    });
  });

  it("ignores unknown commands and multiline drafts", () => {
    expect(slashCommandArgumentQuery("/missing value", commands)).toBeUndefined();
    expect(slashCommandArgumentQuery("/north login\nnext", commands)).toBeUndefined();
  });
});

describe("withVoiceCommand", () => {
  it("offers /voice only while voice mode is available, in place of a core command of that name", () => {
    const core: AppCommand[] = [
      { name: "compact", description: "Compact", source: "command" },
      { name: "voice", description: "Someone else's", source: "prompt" },
    ];
    expect(withVoiceCommand(core, false)).toBe(core);
    expect(withVoiceCommand(core, true)).toEqual([VOICE_COMMAND, core[0]]);
    // Its argument suggestions would come from the core, which doesn't know it.
    expect(slashCommandArgumentQuery("/voice ", core.slice(0, 1))).toBeUndefined();
  });
});

describe("retained image drafts", () => {
  it("keeps upload preview metadata out of the strict draft and send image format", () => {
    const image: ComposerImage = { id: "local-preview", name: "photo.png", mimeType: "image/png", data: "aW1hZ2U=" };
    expect(sessionImageSchema.safeParse(image).success).toBe(false);
    expect(sessionImageSchema.parse(composerImagePayload(image))).toEqual({ mimeType: "image/png", data: "aW1hZ2U=" });
  });
  it("preserves exact bytes and MIME without claiming original filename/attachment identity", () => {
    const original = { mimeType: "image/png" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" };
    const before = { ...original };
    const result = applyComposerImageDraft([], { id: 7, text: "", images: [original] });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject(original);
    expect(result[0]?.name).toContain("original name unavailable");
    expect(result[0]?.id).toBe("retained-draft-7-0");
    expect(original).toEqual(before);
  });
  it("keeps existing unsent work and deduplicates images instead of silently evicting it", () => {
    const unsent: ComposerImage = { id: "local-existing", name: "My unsent image", data: "existing", mimeType: "image/png" };
    expect(applyComposerImageDraft([unsent], { id: 8, text: "", images: [unsent] })).toEqual([unsent]);
    const result = applyComposerImageDraft([unsent], { id: 9, text: "", images: [{ data: "retained", mimeType: "image/png" }] });
    expect(result.map(image => image.data)).toEqual(["existing", "retained"]);
    expect(applyComposerImageDraft([unsent], { id: 10, text: "Text only" })).toEqual([unsent]);
  });
});

describe("mergeUniqueComposerImages", () => {
  const image = (id: string, data: string): ComposerImage => ({
    id,
    data,
    mimeType: "image/png",
    name: `${id}.png`,
  });

  it("skips duplicate image data across existing and newly selected attachments", () => {
    const existing = image("existing", "same-data");
    const unique = image("unique", "different-data");

    expect(mergeUniqueComposerImages(
      [existing],
      [image("duplicate-one", "same-data"), unique, image("duplicate-two", "different-data")],
    )).toEqual([existing, unique]);
  });
});

describe("isSupportedImageType", () => {
  it("accepts model-ready raster formats and rejects other clipboard files", () => {
    expect(isSupportedImageType("image/png")).toBe(true);
    expect(isSupportedImageType("image/webp")).toBe(true);
    expect(isSupportedImageType("image/svg+xml")).toBe(false);
    expect(isSupportedImageType("application/pdf")).toBe(false);
  });
});

describe("composerMentionQuery", () => {
  const triggers = ["@", "#"];
  it("asks only when the word before the caret starts with a trigger", () => {
    expect(composerMentionQuery("see @src/ma", 11, triggers)).toEqual({ text: "see @src/ma", cursor: 11 });
    expect(composerMentionQuery("@", 1, triggers)).toEqual({ text: "@", cursor: 1 });
    expect(composerMentionQuery("fix #12 now", 7, triggers)).toEqual({ text: "fix #12 now", cursor: 7 });
    expect(composerMentionQuery("fix #12 now", 11, triggers)).toBeUndefined();
    expect(composerMentionQuery("mail ari@sample", 15, triggers)).toBeUndefined();
    expect(composerMentionQuery("plain words", 5, triggers)).toBeUndefined();
    expect(composerMentionQuery("see @src", 3, triggers)).toBeUndefined();
  });

  it("keeps a quoted mention open across spaces until its closing quote", () => {
    expect(composerMentionQuery('open @"My Docs/pl', 17, triggers)).toEqual({ text: 'open @"My Docs/pl', cursor: 17 });
    expect(composerMentionQuery('open @"My Docs" now', 19, triggers)).toBeUndefined();
  });

  it("rejects a caret outside the text", () => {
    expect(composerMentionQuery("@x", 5, triggers)).toBeUndefined();
  });
});

describe("composerActiveCursor", () => {
  const triggers = ["@", "#"];

  it("skips cursor tracking during ordinary typing and slash commands", () => {
    expect(composerActiveCursor("hello world", 5, triggers, commands)).toBeUndefined();
    expect(composerActiveCursor("/north", 6, triggers, commands)).toBeUndefined();
    expect(composerActiveCursor("/north @file", 12, triggers, commands)).toBeUndefined();
    expect(composerActiveCursor("see @src", 8, undefined, commands)).toBeUndefined();
  });

  it("tracks caret only when an active mention trigger is at the caret", () => {
    expect(composerActiveCursor("see @src/ma and more", 11, triggers, commands)).toBe(11);
    expect(composerActiveCursor("see @src/ma and more", 20, triggers, commands)).toBeUndefined();
    expect(composerActiveCursor("check #42", 9, triggers, commands)).toBe(9);
  });
});
