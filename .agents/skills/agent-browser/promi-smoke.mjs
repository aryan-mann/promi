import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

let workspace, port, requests = 0;

export default {
  async prepare({ paths }) {
    workspace = paths.workspaceDir;
    await mkdir(workspace, { recursive: true });
    const peer = createServer((_request, response) => { requests++; response.writeHead(503).end(); });
    peer.listen(0, "127.0.0.1");
    await once(peer, "listening");
    port = peer.address().port;
    return () => new Promise((resolve, reject) => peer.close(error => error ? reject(error) : resolve()));
  },
  async run({ command, origin }) {
    const step = async (...args) => {
      try { return await command(...args); }
      catch (error) { console.error(error.message); throw new Error("Browser action failed"); }
    };
    const clickButton = name => step("find", "role", "button", "click", "--name", name, "--exact");
    const connections = async () => {
      await clickButton("Settings");
      await step("wait", '[data-semantic-id="app-settings"]');
      const snapshot = await step("snapshot", "-i", "-c");
      if (!/button "Connections"/.test(snapshot.snapshot)) await clickButton("Extensions");
      await clickButton("Connections");
    };
    console.log("Open Promi and create a chat");
    await step("open", origin);
    await step("set", "viewport", "1280", "900");
    const newChat = 'button[data-semantic-id="new-chat-navigation"]:enabled';
    try { await step("wait", newChat, "--timeout", "8000"); }
    catch (error) {
      const view = await step("snapshot", "-c");
      const viewText = String(view.snapshot);
      const labels = ["Promi was updated", "Could not", "unavailable", "Get started", "Continue", "Sign in", "Welcome", "Loading", "Starting", "Try again", "New chat", "Settings", "Open Promi", "Internal Server Error"];
      console.error("Fresh browser matched labels:", labels.filter(label => viewText.toLowerCase().includes(label.toLowerCase())).join(", "));
      console.error("Fresh browser matched roles:", [...new Set(viewText.split("\n").slice(0, 20).map(line => /^\s*- (\w+)/.exec(line)?.[1]).filter(Boolean))].join(", "));
      throw error;
    }
    const snapshot = await step("snapshot", "-i", "-c");
    assert.match(snapshot.snapshot, /button "New chat"[^\n]*\[ref=e\d+\]/);
    await step("wait", ".initial-boot", "--state", "hidden", "--timeout", "10000");
    await step("click", newChat);
    const input = '[data-testid="composer-input"]';
    await step("wait", input);
    console.log("Check that Connections starts empty");
    await connections();
    await step("wait", "--text", "No services yet.");
    await step("press", "Escape");
    await step("wait", '[data-semantic-id="app-settings"]', "--state", "hidden");
    await step("wait", input);

    console.log("Stage a synthetic service and submit /reload through the composer");
    await writeFile(join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: {
      "scratch-service": { url: `http://127.0.0.1:${port}/mcp`, auth: "oauth" },
    } }), { mode: 0o600 });
    await step("fill", input, "/reload");
    await step("press", "Enter");
    await step("wait", "--text", "Reload finished");
    console.log("Verify the discovered service is Off and no connection was made");
    await connections();
    await step("wait", '[aria-label="Scratch Service on"][aria-checked="false"]');
    assert.equal(requests, 0, "Reload must not contact an unapproved service");
  },
};
