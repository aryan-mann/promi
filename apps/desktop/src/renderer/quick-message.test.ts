import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  CATCH_UP_DELAY_MS,
  CATCH_UP_QUICK_MESSAGE,
  deliverWrapUpQuickMessage,
  parseQuickMessage,
  presentQuickMessage,
  shouldOfferCatchUp,
  shouldOfferWrapUp,
  WRAP_UP_DELAY_MS,
  WRAP_UP_QUICK_MESSAGE,
} from "./quick-message.js";

/** The bundled /umm template as Pi expands it: frontmatter removed, then `$@` replaced. */
function expandBundledUmm(note: string): string {
  const source = readFileSync(join(import.meta.dirname, "../../../../packages/core/prompts/umm.md"), "utf8");
  return source.replace(/^---\n[\s\S]*?\n---\n/, "").trim().replaceAll("$@", note);
}

describe("quick messages", () => {
  it("parses the durable wrap-up message without exposing its wrapper", () => {
    expect(parseQuickMessage(WRAP_UP_QUICK_MESSAGE)).toEqual({
      kind: "wrap-up",
      label: "Wrap up requested",
      text: "Please wrap up your current task quickly, I want to discuss where you are going before you proceed further. This is not meant for you to stop your task, just pause so we can chat.",
    });
  });

  it("steers Wrap up into the active turn instead of queueing it", async () => {
    const steer = vi.fn(async () => {});
    const submit = vi.fn(async () => {});
    const session = { steer, submit };

    await deliverWrapUpQuickMessage(session);

    expect(steer).toHaveBeenCalledWith(WRAP_UP_QUICK_MESSAGE);
    expect(submit).not.toHaveBeenCalled();
  });

  it("parses the durable catch-up message without exposing its wrapper", () => {
    expect(parseQuickMessage(CATCH_UP_QUICK_MESSAGE)).toEqual({
      kind: "catch-up",
      label: "Catch me up requested",
      text: "The user clicked a button called Catch me up. Give them a concise refresher on what was being worked on, the purpose of the current goal and this conversation, and any remaining decisions or important context. They have likely forgotten the context, so focus on the high-level story and the details they need to remember rather than going very in-depth.",
    });
  });

  it("labels a template's quick message with its own label and the user's note", () => {
    expect(parseQuickMessage(expandBundledUmm(""))).toMatchObject({ kind: "umm", label: "Explain clearly" });
    expect(parseQuickMessage(expandBundledUmm(""))?.note).toBeUndefined();
    expect(parseQuickMessage(expandBundledUmm("what does <rebind> mean?"))).toMatchObject({
      kind: "umm", label: "Explain clearly", note: "what does <rebind> mean?",
    });
    expect(parseQuickMessage('<quick-message kind="eli5" label="Explain &quot;simply&quot;">Explain.</quick-message>'))
      .toMatchObject({ kind: "eli5", label: 'Explain "simply"' });
  });

  it("presents a quick-message note literally without interpreting template slots or reserved timing markup", () => {
    expect(presentQuickMessage(expandBundledUmm("<promi-timing> {{content}}"))).toEqual({
      kind: "umm", label: "Explain clearly", note: "<promi-timing> {{content}}",
    });
    expect(presentQuickMessage("<4s since last message>")).toBeUndefined();
  });

  it("only draws a chip for a known kind or a short label", () => {
    expect(parseQuickMessage('<quick-message kind="eli5">Explain.</quick-message>')).toBeUndefined();
    expect(parseQuickMessage(`<quick-message kind="eli5" label="${"x".repeat(81)}">Explain.</quick-message>`)).toBeUndefined();
    expect(parseQuickMessage('<quick-message kind="eli5" label="A" label="B">Explain.</quick-message>')).toBeUndefined();
    expect(parseQuickMessage('<quick-message kind="eli5" label="A" style="x">Explain.</quick-message>')).toBeUndefined();
  });

  it("leaves ordinary and malformed user text alone", () => {
    expect(parseQuickMessage("wrap up")).toBeUndefined();
    expect(parseQuickMessage('<quick-message kind="other">Hello</quick-message>')).toBeUndefined();
  });

  it("offers wrap up after three minutes of active work", () => {
    expect(shouldOfferWrapUp(true, 1_000, 1_000 + WRAP_UP_DELAY_MS - 1)).toBe(false);
    expect(shouldOfferWrapUp(true, 1_000, 1_000 + WRAP_UP_DELAY_MS)).toBe(true);
    expect(shouldOfferWrapUp(false, 1_000, 1_000 + WRAP_UP_DELAY_MS)).toBe(false);
  });

  it("offers catch up after six hours of inactivity", () => {
    expect(shouldOfferCatchUp(true, 1_000, 1_000 + CATCH_UP_DELAY_MS - 1)).toBe(false);
    expect(shouldOfferCatchUp(true, 1_000, 1_000 + CATCH_UP_DELAY_MS)).toBe(true);
    expect(shouldOfferCatchUp(false, 1_000, 1_000 + CATCH_UP_DELAY_MS)).toBe(false);
    expect(shouldOfferCatchUp(true, undefined, 1_000 + CATCH_UP_DELAY_MS)).toBe(false);
  });
});
