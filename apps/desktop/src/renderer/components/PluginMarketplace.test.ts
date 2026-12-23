import { pluginStateSchema } from "@promi/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { pluginCategoryGroups, pluginSources, PluginSettingsPage } from "./PluginMarketplace.js";

const plugin = pluginStateSchema.parse({
  id: "sample-plugin", name: "Sample plugin", description: "Sample settings",
  category: "Work", source: "Built by you", activation: "automatic", preference: "automatic",
  status: "enabled", installed: true, enabled: true, canDisable: true,
});
function render(configurationSchema?: typeof plugin.configurationSchema) {
  return renderToStaticMarkup(createElement(PluginSettingsPage, {
    plugin: { ...plugin, ...(configurationSchema ? { configurationSchema } : {}) },
    disabled: false, management: null, onUpdate: () => {},
  }));
}

describe("plugin settings tabs", () => {
  it("offers Configuration, Access and Manage even without a configuration schema", () => {
    const html = render();
    expect(html).toContain('aria-label="Sample plugin settings"');
    expect(html).toMatch(/role="tab"[^>]*>Configuration</);
    expect(html).toMatch(/role="tab"[^>]*>Access</);
    expect(html).toMatch(/role="tab"[^>]*>Manage</);
    expect(html).toContain("No configuration needed.");
  });
  it("keeps schema-generated settings under the default Configuration tab", () => {
    const html = render({ type: "object", properties: {
      label: { type: "string", title: "List title", description: "Title shown above the list", default: "Reading" },
    }, required: [], additionalProperties: false });
    expect(html).toContain("List title");
    expect(html).toContain('value="Reading"');
    expect(html).not.toContain("No configuration needed.");
    expect(html).not.toContain('data-semantic-id="plugin-page-approvals"');
  });
});

it("shows a retained unavailable choice's label and explanation without selecting a replacement", () => {
  const html = renderToStaticMarkup(createElement(PluginSettingsPage, {
    plugin: { ...plugin, configuration: { provider: "one" },
      configurationSchema: { type: "object", properties: {
        provider: { type: "string", title: "Provider", description: "Choose a service", default: "one", enum: ["one", "two"],
          enumOptions: { one: { label: "Service One", requiresEnv: ["ONE_API_KEY"] }, two: { label: "Service Two" } } },
      }, required: [], additionalProperties: false },
      configurationAvailability: { provider: { one: { available: false, message: "Set ONE_API_KEY privately." }, two: { available: true, message: "Available." } } },
    }, disabled: false, management: null, onUpdate: () => {},
  }));
  expect(html).toContain("Service One");
  expect(html).toContain('role="status">Set ONE_API_KEY privately.');
  expect(html).not.toContain("Service Two</span>");
});

describe("plugin list order", () => {
  it("puts built-in sources first and personal plugins last", () => {
    expect(pluginSources(["Built by you", "promi-plugins", "Optional", "Other plugins", "Core", "Acme", "Core"]))
      .toEqual(["Core", "Optional", "Acme", "promi-plugins", "Other plugins", "Built by you"]);
  });
  it("groups by category with built-in categories last and switchable plugins first", () => {
    const row = (id: string, category: string, canDisable = true) => ({ ...plugin, id, name: id, category, canDisable });
    const groups = pluginCategoryGroups([
      row("search", "Core", false), row("memory", "Optional features"), row("theme", "Appearance"),
      row("zeta", "Work"), row("alpha", "Work"), row("fixed", "Work", false),
    ]);
    expect(groups.map((group) => group.category)).toEqual(["Appearance", "Work", "Optional features", "Core"]);
    expect(groups[1]?.plugins.map((member) => member.id)).toEqual(["alpha", "zeta", "fixed"]);
  });
});
