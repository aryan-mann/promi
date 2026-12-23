import { CONNECTIONS_COMMAND, withConnectionsCommand } from "./composer/suggestion-queries.js";
import { describe, expect, it } from "vitest";

import {
  connectionDisplayName,
  connectionIndicatorStatus,
} from "./ConnectionSettings.js";

it("reserves the local connections shortcut while retaining other commands", () => {
  const other = { name: "reload", description: "Refresh", source: "command" as const };
  expect(withConnectionsCommand([{ ...other, name: "Connections" }, other])).toEqual([CONNECTIONS_COMMAND, other]);
});

describe("connectionDisplayName", () => {
  const pluginNames = new Map([
    ["example", "Example tools"],
    ["acme", "Acme Cloud"],
  ]);

  it("uses the owning plugin name for its default connections server", () => {
    expect(connectionDisplayName("example__connections", pluginNames)).toBe("Example tools");
  });

  it("keeps a distinct server label when a plugin contributes more than one", () => {
    expect(connectionDisplayName("acme__analytics_api", pluginNames)).toBe(
      "Acme Cloud · Analytics Api",
    );
  });

  it("humanizes manually configured server identifiers", () => {
    expect(connectionDisplayName("modeling-grafana", pluginNames)).toBe("Modeling Grafana");
    expect(connectionDisplayName("wandb", pluginNames)).toBe("Wandb");
  });
});

describe("connectionIndicatorStatus", () => {
  it("distinguishes healthy, waiting, disabled, and failed connections", () => {
    expect(connectionIndicatorStatus(false, "connected")).toBe("connected");
    expect(connectionIndicatorStatus(false, "idle")).toBe("waiting");
    expect(connectionIndicatorStatus(false, "needs-auth")).toBe("waiting");
    expect(connectionIndicatorStatus(true, "connected")).toBe("disabled");
    expect(connectionIndicatorStatus(false, "failed")).toBe("error");
  });
});
