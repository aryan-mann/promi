import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  discoverAgentPlugins,
  formatAgentPluginServerName,
} from "../src/core/system/plugins/manifest.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function contributionPlugin(promi: Record<string, unknown>, files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "prom-agent-plugin-contributions-"));
  roots.push(root);
  const plugin = join(root, "viewer");
  mkdirSync(join(plugin, "com.promi", "ui"), { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "viewer",
    extensions: { "com.promi": promi },
  }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(plugin, name), content);
  return root;
}

const tableViewer = {
  id: "table",
  kind: "fileViewer",
  title: "Table",
  fileSuffixes: [".CSV", ".tsv"],
  entry: "./com.promi/ui/table.html",
};

describe("Agent Plugin UI contributions", () => {
  it("discovers file viewers with a content generation", () => {
    const root = contributionPlugin({ contributions: [tableViewer] }, { "com.promi/ui/table.html": "<p>v1</p>" });
    const diagnostics: string[] = [];
    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(diagnostics).toEqual([]);
    expect(plugin?.contributions).toEqual([{
      id: "table",
      kind: "fileViewer",
      title: "Table",
      fileSuffixes: [".csv", ".tsv"],
      entryPath: join(plugin?.root ?? "", "com.promi", "ui", "table.html"),
      generation: expect.stringMatching(/^[a-f\d]{16}$/),
      permissions: { capabilities: ["scripts", "file.read", "file.save"], reason: "Run this interactive page and read or save its bound file." },
    }]);

    writeFileSync(join(root, "viewer", "com.promi", "ui", "table.html"), "<p>v2</p>");
    const [changed] = discoverAgentPlugins([root]);
    expect(changed?.contributions[0]?.generation).not.toBe(plugin?.contributions[0]?.generation);
  });

  it("discovers declared least-privilege access and rejects unsupported sandbox requests", () => {
    const root = contributionPlugin({ contributions: [
      { ...tableViewer, permissions: { capabilities: ["scripts", "file.read"], reason: "Show a read-only chart." } },
      { ...tableViewer, id: "unsafe", permissions: { capabilities: ["same-origin"], reason: "App access" } },
      { ...tableViewer, id: "raw", sandbox: "allow-same-origin" },
    ] }, { "com.promi/ui/table.html": "<p></p>" });
    const diagnostics: string[] = [];
    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });
    expect(plugin?.contributions).toHaveLength(1);
    expect(plugin?.contributions[0]?.permissions).toEqual({ capabilities: ["scripts", "file.read"], reason: "Show a read-only chart." });
    expect(diagnostics).toHaveLength(2);
  });

  it("refuses plugins for an API this Promi lacks before reading their fields", () => {
    // A later API may add fields this Promi does not know; the version is still checked first.
    const future = contributionPlugin({ apiVersion: 5, panels: [], contributions: [tableViewer] }, { "com.promi/ui/table.html": "<p></p>" });
    const diagnostics: string[] = [];
    expect(discoverAgentPlugins([future], { onDiagnostic: (message) => diagnostics.push(message) })).toEqual([]);
    expect(diagnostics).toEqual([
      "Agent Plugin viewer is invalid: It needs Promi plugin API 5, and this Promi provides 1, 2, 3, 4. " +
        "Update Promi, or use a release of the plugin made for this version. It was not activated.",
    ]);
  });

  it("requires page entries to live in the com.promi folder", () => {
    const root = contributionPlugin({ contributions: [{ ...tableViewer, entry: "./ui/table.html" }] }, { "com.promi/ui/table.html": "<p></p>" });
    const diagnostics: string[] = [];
    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });
    expect(plugin?.contributions).toEqual([]);
    expect(diagnostics[0]).toContain("Agent Plugin viewer ignores invalid contribution 1");
  });

  it("discovers thread panels bound to a file inside the chat folder only", () => {
    const panel = { id: "board", kind: "threadPanel", title: "Board", entry: "./com.promi/ui/table.html" };
    const root = contributionPlugin({
      contributions: [
        { ...panel, file: "boards/task-board.json" },
        { ...panel, id: "up", file: "../outside.json" },
        { ...panel, id: "inner-up", file: "boards/../../outside.json" },
        { ...panel, id: "absolute", file: "/etc/hosts" },
        { ...panel, id: "dot", file: "./task-board.json" },
      ],
    }, { "com.promi/ui/table.html": "<p></p>" });
    const diagnostics: string[] = [];
    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(plugin?.contributions).toEqual([expect.objectContaining({ id: "board", kind: "threadPanel", file: "boards/task-board.json" })]);
    expect(diagnostics.map((message) => message.replace(/:[\s\S]*/u, ""))).toEqual([
      "Agent Plugin viewer ignores invalid contribution 2",
      "Agent Plugin viewer ignores invalid contribution 3",
      "Agent Plugin viewer ignores invalid contribution 4",
      "Agent Plugin viewer ignores invalid contribution 5",
    ]);
  });

  it("discovers tool-linked thread panels and Main Chat sidebar entries", () => {
    const page = { title: "Board", entry: "./com.promi/ui/table.html" };
    const root = contributionPlugin({
      contributions: [
        { ...page, id: "board", kind: "threadPanel", file: "task-board.json", tools: ["task_add", "task_add", "mcp__ref__echo"] },
        { ...page, id: "bad-tool", kind: "threadPanel", file: "task-board.json", tools: ["has space"] },
        { ...page, id: "no-tools", kind: "threadPanel", file: "task-board.json", tools: [] },
        { ...page, id: "home", kind: "sidebarEntry", file: "boards/all.json" },
        { ...page, id: "home-up", kind: "sidebarEntry", file: "../all.json" },
        { ...page, id: "home-tools", kind: "sidebarEntry", file: "all.json", tools: ["task_add"] },
      ],
    }, { "com.promi/ui/table.html": "<p></p>" });
    const diagnostics: string[] = [];
    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(plugin?.contributions).toEqual([
      expect.objectContaining({ id: "board", kind: "threadPanel", file: "task-board.json", tools: ["task_add", "mcp__ref__echo"] }),
      expect.objectContaining({ id: "home", kind: "sidebarEntry", file: "boards/all.json" }),
    ]);
    expect(diagnostics.map((message) => message.replace(/:[\s\S]*/u, ""))).toEqual([
      "Agent Plugin viewer ignores invalid contribution 2",
      "Agent Plugin viewer ignores invalid contribution 3",
      "Agent Plugin viewer ignores invalid contribution 5",
      "Agent Plugin viewer ignores invalid contribution 6",
    ]);
  });

  it("skips each invalid, duplicate or escaping contribution on its own", () => {
    const root = contributionPlugin({
      contributions: [
        tableViewer,
        { ...tableViewer, title: "Duplicate" },
        { ...tableViewer, id: "sidebar", kind: "sidebar" },
        { ...tableViewer, id: "outside", entry: "./com.promi/../../outside.html" },
        { ...tableViewer, id: "missing", entry: "./com.promi/ui/missing.html" },
        { ...tableViewer, id: "linked", entry: "./com.promi/ui/linked.html" },
      ],
    }, { "com.promi/ui/table.html": "<p></p>" });
    writeFileSync(join(root, "outside.html"), "<p>outside</p>");
    symlinkSync(join(root, "outside.html"), join(root, "viewer", "com.promi", "ui", "linked.html"));
    const diagnostics: string[] = [];
    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(plugin?.contributions.map((contribution) => contribution.id)).toEqual(["table"]);
    expect(diagnostics).toHaveLength(5);
    expect(diagnostics[0]).toBe("Agent Plugin viewer ignores duplicate contribution id table");
    expect(diagnostics[1]).toContain("Agent Plugin viewer ignores invalid contribution 3");
    expect(diagnostics[2]).toContain("Agent Plugin viewer ignores invalid contribution 4");
    expect(diagnostics[3]).toBe("Agent Plugin viewer ignores contribution missing: com.promi/ui/missing.html must be a regular file inside the plugin");
    expect(diagnostics[4]).toBe("Agent Plugin viewer ignores contribution linked: com.promi/ui/linked.html must be a regular file inside the plugin");
  });
});

const SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

function writePlugin(directory: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "plugin.json"), JSON.stringify({ $schema: SCHEMA, ...manifest }));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(directory, name, ".."), { recursive: true });
    writeFileSync(join(directory, name), content);
  }
}

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

describe("Agent Plugin discovery", () => {
  it("reads a plugin's com.promi extension into one plugin with its package, skills and form", () => {
    const root = tempRoot("prom-agent-plugin-discovery-");
    const valid = join(root, "valid");
    writePlugin(valid, {
      name: "valid-plugin",
      version: "1.2.0",
      description: "Client-specific behavior.",
      extensions: {
        "com.promi": {
          displayName: "Valid",
          category: "Examples",
          defaultEnabled: true,
          package: { source: "./com.promi/tools", skills: [] },
          tools: { pinned: ["valid_tool"] },
          configuration: {
            schema: {
              type: "object",
              properties: { greeting: { type: "string", title: "Greeting", description: "Word.", default: "Hi" } },
              required: [],
              additionalProperties: false,
            },
            target: { type: "custom-json", path: "extensions/valid/config.json" },
          },
        },
      },
      unknown: "ignored",
    }, {
      "com.promi/tools/package.json": "{}",
      "skills/acme/SKILL.md": "---\nname: acme\ndescription: Example company context.\n---\n\n# Acme\n",
    });
    writePlugin(join(root, "invalid"), {});
    writeFileSync(join(root, "invalid", "plugin.json"), "{ invalid");
    const diagnostics: string[] = [];

    const plugins = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(plugins).toHaveLength(1);
    expect(plugins[0]).toMatchObject({
      root: realpathSync(valid),
      version: "1.2.0",
      hasMcpServers: false,
      definition: {
        id: "valid-plugin",
        name: "Valid",
        category: "Examples",
        source: "Other plugins",
        activation: "automatic",
        visibility: "settings",
        package: { source: join(realpathSync(valid), "com.promi", "tools"), skills: [] },
        tools: { pinned: ["valid_tool"] },
        configuration: { target: { type: "custom-json", path: "extensions/valid/config.json" } },
      },
      skillPaths: [join(realpathSync(valid), "skills", "acme")],
    });
    expect(diagnostics).toContainEqual(expect.stringContaining("ignores unknown plugin.json field: unknown"));
    expect(diagnostics).toContainEqual(expect.stringContaining("/invalid is invalid"));
  });

  it("treats a folder without plugin.json as a collection, one level deep, named by its collection file", () => {
    const root = tempRoot("prom-agent-plugin-collection-");
    const collection = join(root, "acme-plugins");
    writePlugin(join(collection, "alpha"), { name: "alpha", extensions: { "com.promi": { category: "Work" } } });
    writePlugin(join(collection, "beta"), { name: "beta" });
    writePlugin(join(collection, "deeper", "gamma"), { name: "gamma" });
    mkdirSync(join(collection, "com.promi"), { recursive: true });
    writeFileSync(join(collection, "com.promi", "collection.json"), JSON.stringify({ displayName: "Acme plugins" }));
    writePlugin(join(root, "unnamed-collection", "delta"), { name: "delta" });
    writePlugin(join(root, "solo"), { name: "solo" });
    writePlugin(join(root, ".hidden"), { name: "hidden" });
    const diagnostics: string[] = [];

    const plugins = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(plugins.map(({ definition }) => [definition.id, definition.source, definition.category])).toEqual([
      ["alpha", "Acme plugins", "Work"],
      ["beta", "Acme plugins", "Other"],
      ["solo", "Other plugins", "Other"],
      ["delta", "Unnamed Collection", "Other"],
    ]);
    expect(diagnostics).toEqual([]);
  });

  it("skips a later plugin with a name already found and plugins that escape their collection", () => {
    const first = tempRoot("prom-agent-plugin-first-");
    const second = tempRoot("prom-agent-plugin-second-");
    const outside = tempRoot("prom-agent-plugin-outside-");
    writePlugin(join(first, "one"), { name: "shared" });
    writePlugin(join(second, "collection", "two"), { name: "shared" });
    writePlugin(join(second, "collection", "three"), { name: "three" });
    writePlugin(join(outside, "escape"), { name: "escape" });
    symlinkSync(join(outside, "escape"), join(second, "collection", "escape"), "dir");
    const diagnostics: string[] = [];

    const plugins = discoverAgentPlugins([first, second], {
      onDiagnostic: (message) => diagnostics.push(message),
      rootSources: { [first]: "Built by you" },
    });

    expect(plugins.map(({ definition }) => [definition.id, definition.source])).toEqual([
      ["shared", "Built by you"],
      ["three", "Collection"],
    ]);
    expect(diagnostics).toEqual([
      `${join(second, "collection", "escape")}: a plugin in a collection must stay inside the collection; it was skipped`,
      `Agent Plugin shared at ${realpathSync(join(second, "collection", "two"))} is skipped: ${realpathSync(join(first, "one"))} already uses that name`,
    ]);
  });

  it("drops each invalid com.promi field on its own and keeps built-in-only fields for Promi", () => {
    const root = tempRoot("prom-agent-plugin-fields-");
    writePlugin(join(root, "fields"), {
      name: "fields",
      extensions: {
        "com.promi": {
          displayName: "Fields",
          required: true,
          hidden: true,
          defaultEnabled: "yes",
          package: "promi:unsupported",
          stylesheet: "./styles/theme.css",
          catalog: "./promi/catalog.json",
        },
        promi: { displayName: "Old namespace" },
      },
    });
    const diagnostics: string[] = [];

    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(plugin?.definition).toMatchObject({ name: "Fields", activation: "disabled", visibility: "settings" });
    expect(plugin?.definition.package).toBeUndefined();
    expect(plugin?.stylesheet).toBeUndefined();
    expect(diagnostics.map((message) => message.replace(/:[\s\S]*/u, ""))).toEqual([
      "Agent Plugin fields ignores invalid com.promi.required",
      "Agent Plugin fields ignores invalid com.promi.hidden",
      "Agent Plugin fields ignores invalid com.promi.defaultEnabled",
      "Agent Plugin fields ignores invalid com.promi.stylesheet",
      "Agent Plugin fields ignores invalid com.promi.catalog",
      "Agent Plugin fields ignores invalid com.promi.package",
    ]);
  });

  it("accepts remote packages and refuses local ones outside com.promi or the plugin", () => {
    const root = tempRoot("prom-agent-plugin-packages-");
    const package_ = (name: string, source: string) =>
      writePlugin(join(root, name), { name, extensions: { "com.promi": { package: source } } }, { "tools/package.json": "{}", "com.promi/tools/package.json": "{}" });
    package_("remote", "git:git@github.com:acme/tools@0123abc");
    package_("outside-folder", "./tools");
    package_("escape", "./com.promi/../../remote");
    package_("absolute", "/etc");
    package_("missing", "./com.promi/missing");
    const diagnostics: string[] = [];

    const plugins = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });

    expect(Object.fromEntries(plugins.map(({ definition }) => [definition.id, definition.package]))).toEqual({
      absolute: undefined,
      escape: undefined,
      missing: undefined,
      "outside-folder": undefined,
      remote: "git:git@github.com:acme/tools@0123abc",
    });
    expect(diagnostics).toHaveLength(4);
    expect(diagnostics.every((message) => message.includes("ignores invalid com.promi.package"))).toBe(true);
  });

  it("normalizes the server prefix used by pi-mcp-adapter", () => {
    expect(formatAgentPluginServerName("example.tools", "managed mcp")).toBe(
      "example_tools__managed_mcp",
    );
  });
});

describe("OpenAI manifest presentation", () => {
  function openAiPlugin(manifest: Record<string, unknown>, files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "prom-agent-plugin-openai-"));
    roots.push(root);
    const plugin = join(root, "crm");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: "crm-notes",
      ...manifest,
    }));
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(plugin, name, ".."), { recursive: true });
      writeFileSync(join(plugin, name), content);
    }
    return root;
  }
  const discover = (root: string) => {
    const diagnostics: string[] = [];
    const [plugin] = discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) });
    return { definition: plugin?.definition, diagnostics };
  };

  it("uses the inline OpenAI interface only where Promi and the root manifest say nothing", () => {
    const inline = { "com.openai": { interface: { displayName: "CRM Notes", shortDescription: "Summarize CRM notes" } } };
    expect(discover(openAiPlugin({ extensions: inline })).definition)
      .toMatchObject({ name: "CRM Notes", description: "Summarize CRM notes" });
    expect(discover(openAiPlugin({
      description: "Root description",
      extensions: { ...inline, "com.promi": { displayName: "Promi name" } },
    })).definition).toMatchObject({ name: "Promi name", description: "Root description" });
  });

  it("falls back to the .codex-plugin overlay only when the inline object is absent, never merging them", () => {
    const overlay = JSON.stringify({ name: "crm-notes", interface: { displayName: "Overlay name", shortDescription: "Overlay text" } });
    expect(discover(openAiPlugin({}, { ".codex-plugin/plugin.json": overlay })).definition)
      .toMatchObject({ name: "Overlay name", description: "Overlay text" });
    expect(discover(openAiPlugin(
      { extensions: { "com.openai": { interface: { shortDescription: "Inline text" } } } },
      { ".codex-plugin/plugin.json": overlay },
    )).definition).toMatchObject({ name: "Crm Notes", description: "Inline text" });
  });

  it("says which OpenAI parts Promi does not use", () => {
    const { diagnostics } = discover(openAiPlugin(
      { extensions: { "com.openai": { apps: "./.app.json", interface: { displayName: 42 } } } },
      { "hooks/hooks.json": "{}" },
    ));
    expect(diagnostics[0]).toBe("Agent Plugin crm-notes: Promi does not run Codex lifecycle hooks; they are ignored");
    expect(diagnostics[1]).toBe("Agent Plugin crm-notes: Promi does not use OpenAI registered app mappings (apps); configure MCP servers in mcp.json");
    expect(diagnostics[2]).toContain("Agent Plugin crm-notes ignores the interface in extensions.com.openai");
  });

  it("explains Codex- and Claude-only layouts instead of skipping them silently", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-agent-plugin-compat-"));
    roots.push(root);
    mkdirSync(join(root, "codex-only", ".codex-plugin"), { recursive: true });
    writeFileSync(join(root, "codex-only", ".codex-plugin", "plugin.json"), "{}");
    mkdirSync(join(root, "claude-only", ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, "claude-only", ".claude-plugin", "plugin.json"), "{}");
    mkdirSync(join(root, "unrelated"));
    const diagnostics: string[] = [];
    expect(discoverAgentPlugins([root], { onDiagnostic: (message) => diagnostics.push(message) })).toEqual([]);
    expect(diagnostics).toEqual([
      `${join(root, "claude-only")}: has only a Claude compatibility manifest (.claude-plugin/plugin.json). ` +
        "Promi loads portable Agent Plugins: add a root plugin.json with the Agent Plugins 1.0 schema (keep .claude-plugin/plugin.json for Claude if you like).",
      `${join(root, "codex-only")}: has only a Codex compatibility manifest (.codex-plugin/plugin.json). ` +
        "Promi loads portable Agent Plugins: add a root plugin.json with the Agent Plugins 1.0 schema (keep .codex-plugin/plugin.json for Codex if you like).",
    ]);
  });
});
