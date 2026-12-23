// @vitest-environment happy-dom
import type { SessionContextUsage, TransientNotice } from "@promi/protocol";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildOptionsStatusChips,
  ComposerChatChip,
  formatCacheMissChip,
  formatCompactionFailureChip,
  formatRunFailureChip,
  sanitizeStatusDetail,
} from "./ComposerChatChip.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = undefined;
  }
  host?.remove();
  host = undefined;
});

function renderChip(props: Parameters<typeof ComposerChatChip>[0]): HTMLDivElement {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(createElement(ComposerChatChip, props));
  });
  return host;
}

describe("ComposerChatChip status helpers", () => {
  it("strips internal protocol prefixes and stack frames from status details", () => {
    expect(sanitizeStatusDetail("pi.live: Upstream timeout\n  at worker.ts:12")).toBe("Upstream timeout");
    expect(sanitizeStatusDetail("invalid/runtime: pi.live disconnected")).toBe("live disconnected");
    expect(sanitizeStatusDetail("   \n  at stackOnly:1")).toBeUndefined();
  });

  it("maps run and compaction failures to concise user-facing labels", () => {
    expect(formatRunFailureChip({ reason: "rate_limit", detail: "Error: Try again in 30s" })).toEqual({
      label: "Model busy",
      detail: "Try again in 30s",
    });
    expect(formatRunFailureChip({ reason: "network_error", detail: "pi.live: socket closed" })).toEqual({
      label: "Connection interrupted",
      detail: "socket closed",
    });
    expect(formatCompactionFailureChip({ trigger: "overflow", error: "pi.live: Summary model unavailable" })).toEqual({
      label: "Compaction failed",
      detail: "Summary model unavailable",
    });
  });

  it("builds ordered top status chips for failures, cache-miss notices, and context usage", () => {
    const contextUsage: SessionContextUsage = {
      tokens: 64_000,
      contextWindow: 128_000,
      percent: 50,
    };
    const notices: TransientNotice[] = [{
      id: "notice-1",
      sessionId: "chat-1",
      kind: "cache_miss",
      message: "Prompt cache reset after edits",
      missedTokens: 32_000,
      estimatedAdditionalCost: 0.04,
      createdAt: 1_000,
      expiresAt: 11_000,
    }];

    const chips = buildOptionsStatusChips({
      contextUsage,
      notices,
      runFailure: { reason: "timeout", detail: "Timed out waiting for model" },
      compactionFailure: { trigger: "threshold", error: "Compaction aborted" },
    });

    expect(chips.map((chip) => chip.id)).toEqual([
      "run-failure",
      "compaction-failure",
      "cache-miss",
      "context",
    ]);
    expect(chips[0]).toMatchObject({ tone: "error", label: "Reply timed out" });
    expect(chips[1]).toMatchObject({ tone: "warning", label: "Compaction failed" });
    expect(chips[2]).toMatchObject({ tone: "notice", label: formatCacheMissChip(notices[0]!).label });
    expect(chips[3]).toMatchObject({ tone: "neutral", label: "50% context" });
  });
});

describe("ComposerChatChip rendering", () => {
  it("shows an attention indicator on the Options chip when a failure or cache miss is active", () => {
    const container = renderChip({
      touch: false,
      modelLabel: "Claude Sonnet",
      modelPicker: createElement("div", null, "Picker"),
      costLabel: "$0.02",
      costHistory: [],
      runFailure: { reason: "timeout", detail: "Model did not reply in time" },
    });

    const trigger = container.querySelector('[data-testid="composer-chat-chip"]');
    expect(trigger?.getAttribute("data-tone")).toBe("attention");
    expect(container.querySelector(".composer-options-indicator")?.getAttribute("data-tone")).toBe("error");
  });

  it("renders no indicator dot when only calm context usage is present", () => {
    const container = renderChip({
      touch: false,
      modelLabel: "Claude Sonnet",
      modelPicker: createElement("div", null, "Picker"),
      costLabel: "$0.00",
      costHistory: [],
      contextUsage: { tokens: 10_000, contextWindow: 100_000, percent: 10 },
    });

    const trigger = container.querySelector('[data-testid="composer-chat-chip"]');
    expect(trigger?.getAttribute("data-tone")).toBe("neutral");
    expect(container.querySelector(".composer-options-indicator")).toBeNull();
  });
});
