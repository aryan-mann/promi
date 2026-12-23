import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createNativeFoundation, type PromiRuntime } from "@promi/runtime";
import { openPromiRuntime } from "@promi/runtime/node";
import { createModels, defineExtension, defineTool, fauxAssistantMessage, fauxProvider, fauxToolCall, nativeContext, obj } from "@promi/runtime/testing";
import { expect, it } from "vitest";
import { BashSupervisor } from "../src/core/bash/supervisor.js";
import { durableFilesystem } from "../src/core/filesystem/durable-filesystem.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";

it("executes native QuickJS nested file access through real live trust and deferred discovery", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-native-files-"));
  const paths = createAppPaths({ home: root, env: {} });
  for (const path of requiredDirectories(paths)) await mkdir(path, { recursive: true, mode: 0o700 });
  const note = join(paths.workspaceDir, "note.txt");
  const privateFile = paths.authFile;
  const canary = "private-canary-never-a-model-result";
  await writeFile(note, "authorized note");
  await writeFile(privateFile, JSON.stringify({ private: canary }));
  const trust = new TrustedDirectories(paths, {});
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const supervisor = new BashSupervisor();
  const foundation = createNativeFoundation({ role: "You are Promi. Respect the user's consent and access boundaries." });
  let runtime!: PromiRuntime;
  const filesystem = durableFilesystem({ runtime: () => runtime, paths,
    policy: (id) => trust.policy(id, () => [], paths.workspaceDir), cwd: () => paths.workspaceDir,
    config, supervisor,
  });
  let discoveries = 0;
  const extra = defineTool({ name: "extra_capability", description: "An optional exact test capability", deferred: true, replay: "safe", parameters: obj({}),
    async execute() { discoveries++; return { output: [{ type: "text", text: "discovered" }] }; },
  });
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("codemode", { code: 'text(await tools.read({path: "note.txt"}));' }), { stopReason: "toolUse" }),
    fauxAssistantMessage("Read the authorized note"),
    fauxAssistantMessage(fauxToolCall("codemode", { code: `text(await tools.read({path: ${JSON.stringify(privateFile)}}));` }), { stopReason: "toolUse" }),
    fauxAssistantMessage("The private file is not authorized"),
    fauxAssistantMessage(fauxToolCall("search_tools", { query: "extra_capability" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("read_tools", { tools: [{ name: "extra_capability" }] }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("call_tools", { tool: { name: "extra_capability" }, parameters: {} }), { stopReason: "toolUse" }),
    fauxAssistantMessage("Used the discovered tool"),
  ]);
  const models = createModels(); models.setProvider(faux.provider);
  const nested: string[] = [];
  const opened = await openPromiRuntime({ databaseFile: join(paths.root, "native.sqlite"), lockDirectory: join(paths.root, "core.lock") }, {
    models, extensions: [...foundation.extensions, filesystem.extension, defineExtension({ name: "test.extra", tools: [extra] })],
    env: filesystem.env,
    policy: (call, _conversation, _context, phase) => {
      if (call.parent && phase === "execution") nested.push(call.name);
      return { kind: "allow", revision: "fixture-v1" };
    },
  });
  runtime = opened.runtime;
  try {
    const chat = await runtime.create("chat", { model: { provider: "faux", modelId: "faux-1" }, cwd: paths.workspaceDir });
    expect((await chat.agent(nativeContext)).tools.some((tool) => tool.name === extra.name)).toBe(false);
    for (const [index, content] of ["Read the note", "Try the private file", "Discover the exact optional capability"].entries()) {
      const submitted = await runtime.submit("chat", { type: "input", content, requestId: `intent-${index}` });
      await submitted.wait(nativeContext);
    }
    const history = await runtime.history("chat");
    const text = JSON.stringify(history);
    expect(text).toContain("authorized note");
    expect(text).toContain("outside the trusted directories");
    expect(text).not.toContain(canary);
    expect(nested).toContain("read");
    expect(discoveries).toBe(1);
    expect(await readFile(privateFile, "utf8")).toContain(canary);
  } finally {
    await opened.close(); await foundation.close(); await supervisor.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
