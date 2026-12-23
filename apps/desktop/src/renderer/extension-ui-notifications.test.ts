import { describe, expect, it } from "vitest";

import {
  deferredWaitStatusText,
  extensionNotificationTimeout,
  extensionStatusText,
  formatDeferredWaitDuration,
  pendingDiagnosticToasts,
} from "./components/ExtensionUi.js";
import { terminalTextParts } from "./terminal-text.js";

describe("core error toasts", () => {
  const error = (message: string, at: number, source = "extension") => ({ level: "error" as const, source, message, at });

  it("shows each new error once, collapses repeats and bursts, and skips what was already shown", () => {
    const diagnostics = [
      { level: "warning" as const, source: "plugins", message: "ignored field", at: 5 },
      error("old", 10),
      error("A", 20), error("B", 30), error("A", 40), error("C", 50), error("D", 60, "plugins"),
    ];
    const first = pendingDiagnosticToasts(diagnostics, 10);
    // "A" repeated is shown once, at its newest position; only the newest three are toasts.
    expect(first.show.map((item) => item.message)).toEqual(["A", "C", "D"]);
    expect(first.more).toBe(1);
    expect(first.latestAt).toBe(60);
    // After a refresh with the stored mark, nothing is shown again.
    expect(pendingDiagnosticToasts(diagnostics, first.latestAt)).toEqual({ show: [], more: 0, latestAt: 60 });
    // Warnings never toast; an error recorded later does.
    expect(pendingDiagnosticToasts([...diagnostics, error("E", 70)], 60).show.map((item) => item.message)).toEqual(["E"]);
  });
});

describe("extension status text", () => {
  it("presents MCP connection state instead of configured-server terminology", () => {
    expect(extensionStatusText("mcp", "🔌 MCP: 1 server enabled (1 connected)"))
      .toBe("Connections · Connected");
    expect(extensionStatusText("mcp", "🔌 MCP: 3 servers enabled (2 connected)"))
      .toBe("Connections · 2 of 3 connected");
    expect(extensionStatusText("mcp", "🔌 MCP: 1 server enabled"))
      .toBe("Connections · Not connected");
    expect(extensionStatusText("mcp", "🔌 MCP: connecting to example__connections..."))
      .toBe("Connections · Connecting…");
  });

  it("leaves other extension statuses unchanged", () => {
    expect(extensionStatusText("worker", "2 agents running")).toBe("2 agents running");
  });
});

describe("deferred wait status", () => {
  it("counts down the next pending return", () => {
    expect(deferredWaitStatusText(1, 142_000, 100_000)).toBe("Waiting for 42s");
    expect(deferredWaitStatusText(2, 225_000, 100_000)).toBe("2 waits · next in 2m 5s");
    expect(deferredWaitStatusText(1, 100_000, 100_000)).toBe("Waiting now…");
  });

  it("keeps longer durations compact", () => {
    expect(formatDeferredWaitDuration(3_600)).toBe("1h");
    expect(formatDeferredWaitDuration(9_000)).toBe("2h 30m");
    expect(formatDeferredWaitDuration(90_000)).toBe("1d 1h");
  });
});

describe("extension UI notification timing", () => {
  it("dismisses notifications after five seconds by default", () => {
    expect(extensionNotificationTimeout(130_000, 100_000)).toBe(5_000);
  });

  it("does not keep a notification beyond its remaining lifetime", () => {
    expect(extensionNotificationTimeout(103_000, 100_000)).toBe(3_000);
  });
});

describe("extension UI notification links", () => {
  it("keeps OAuth query parameters while excluding sentence punctuation", () => {
    expect(terminalTextParts("Open https://north.example/oauth?state=abc&code=123."))
      .toEqual([
        { kind: "text", value: "Open " },
        {
          kind: "link",
          value: "https://north.example/oauth?state=abc&code=123",
          href: "https://north.example/oauth?state=abc&code=123",
        },
        { kind: "text", value: "." },
      ]);
  });

  it("preserves port-forward instructions as selectable text", () => {
    expect(terminalTextParts("Run ssh -N -L 19876:127.0.0.1:19876 vm"))
      .toEqual([{ kind: "text", value: "Run ssh -N -L 19876:127.0.0.1:19876 vm" }]);
  });
});
