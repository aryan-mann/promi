import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchSessionFileDownload, uploadChatFile } from "@promi/client";
import { createAppPaths } from "@promi/config";
import { context } from "@promi/runtime/native";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/testing";
import { afterEach, expect, it, vi } from "vitest";
import { openPluginlessNativeApplication } from "../src/core/lifecycle/bootstrap.js";

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  try { for (const dispose of disposals.splice(0).reverse()) await dispose(); }
  finally { vi.unstubAllEnvs(); }
});

it("opens exact uploaded bytes read-only from more than one chat in the native app", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "promi-native-upload-")));
  disposals.push(() => rm(home, { recursive: true, force: true }));
  vi.stubEnv("HOME", home);
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("PROMI_MAIN_CHAT_GREETING", "0");
  const paths = createAppPaths({ home, env: { PROMI_PROFILE_HOME: join(home, "profile"), PROMI_SHARED_AGENTS_DIR: join(home, "agents"), PROMI_RUNTIME_REGISTRY_DIR: join(home, "registry") } });
  const model = fauxProvider({ tokensPerSecond: Infinity, models: [{ id: "local-upload-test" }] });
  const app = await openPluginlessNativeApplication({ paths, scriptedProviders: [model.provider] });
  disposals.push(app.close);
  const { webSocketUrl } = app.connection;
  if (!webSocketUrl) throw new Error("Test listener did not start");
  const connection = { ...app.connection, webSocketUrl };
  const first = await app.service.createSession({ name: "Uploads" });
  disposals.push(() => first.release());
  const second = await app.service.createSession({ name: "Unrelated" });
  disposals.push(() => second.release());
  const one = first.runtime.sessionId, two = second.runtime.sessionId;
  const file = new File(["product,count\r\napples,12\r\n"], "stock.csv");
  const upload = await uploadChatFile(connection, one, file);
  expect(upload.path.startsWith(join(paths.root, "uploads") + "/")).toBe(true);
  const saved = await fetchSessionFileDownload(connection, one, upload.path);
  expect(await saved.text()).toBe(await file.text());
  expect(await (await fetchSessionFileDownload(connection, two, upload.path)).text()).toBe(await file.text());
  expect(app.service.readSessionFile(one, upload.path)).toMatchObject({ path: upload.path, writable: false });
  expect(() => app.service.renameSessionFile(one, upload.path, "changed.csv")).toThrow();
  const pngHeader = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const image = await uploadChatFile(connection, one, new File([pngHeader], "sample.png"));
  expect(app.service.resolveSessionImage(one, image.path)).toMatchObject({ contentType: "image/png" });
  expect(app.service.resolveSessionImage(two, image.path)).toMatchObject({ contentType: "image/png" });
  const ref = { provider: model.provider.id, id: "local-upload-test" };
  await app.service.updateModelProvider(ref.provider, { enabled: true });
  await app.modelSettings.selectModel(ref.provider, ref.id);
  for (const id of [one, two]) {
    await app.service.configureChat(id, ref);
    model.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { path: upload.path }, { id: "read-upload" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Done."),
    ]);
    await app.service.submitSessionMessage(id, { text: `Try reading this upload: ${upload.path}`, images: [] });
    await (await app.runtime.conversation(id)).waitForIdle(context.withAbortSignal(AbortSignal.timeout(2_000), context.BACKGROUND_CONTEXT));
    const result = (await app.service.getSessionTrajectory(id)).items.find(item => item.role === "tool" && item.toolCallId === "read-upload");
    if (!result || result.role !== "tool") throw new Error("Expected a native read result");
    expect(result.isError).toBe(false);
    expect(JSON.stringify(result.content)).toContain("apples,12");
  }
});
