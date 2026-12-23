// @vitest-environment happy-dom
import type { VaultKeyList, VaultStatus } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { vaultMetadataPrefix, vaultStatusOptions } from "../vault-query.js";
import { VaultSettings } from "./VaultSettings.js";

const connection = { serverId: "fixture", httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", token: "fixture" };
const slots = vi.hoisted(() => vi.fn(async () => []));
vi.mock("@promi/client", async original => ({ ...await original<typeof import("@promi/client")>(),
  canEnterVaultSecrets: () => true, fetchPrivateCredentialSlots: slots,
}));
vi.mock("../app-state-query.js", async original => ({ ...await original<typeof import("../app-state-query.js")>(), useCoreConnection: () => connection }));
vi.mock("../vault-hardware.js", async original => ({ ...await original<typeof import("../vault-hardware.js")>(), vaultHardwareAvailable: () => true }));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  slots.mockClear();
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  cleanup.push(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); });
  const publish = (state: VaultStatus["state"]) => client.setQueryData(vaultStatusOptions(connection, client).queryKey,
    { state, revision: 2, epoch: state === "locked" ? 3 : 2, hardwareEnrolled: false });
  const data: VaultKeyList = { revision: 2, entries: [{ id: "12345678-1234-4234-8234-123456789012", key: "example.key", hosts: [],
    description: "Fixture description", hints: [], updatedAt: 0, usedBy: ["Fixture consumer"] }] };
  publish("unlocked");
  client.setQueryData([...vaultMetadataPrefix(connection), "keys", 2], data);
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(VaultSettings))));
  const click = async (text: string) => {
    const button = [...container.querySelectorAll("button")].find(node => node.getAttribute("aria-label") === text || node.textContent?.trim().startsWith(text));
    expect(button, text).toBeDefined();
    await act(async () => button?.click());
  };
  const keyAction = async (label: string) => {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Actions for example.key"]')!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label);
    expect(item, label).toBeDefined();
    await act(async () => item?.click());
  };
  return { container, click, keyAction, publish };
}

it("keeps key details and destinations tucked away and copies only the reference", async () => {
  const { container, click, keyAction } = await mount();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  expect(container.querySelector(".vault-entry-reference")?.textContent).toBe("{{example.key}}");
  expect(container.querySelectorAll(".vault-entry-heading button")).toHaveLength(1);
  expect(container.textContent).toContain("1 approved use");
  expect(container.textContent).not.toContain("Fixture consumer");
  expect(container.querySelector("input[type=password]")).toBeNull();
  expect(slots).not.toHaveBeenCalled();
  await keyAction("Copy reference");
  expect(copy).toHaveBeenCalledExactlyOnceWith("{{example.key}}");
  expect(container.querySelector(".vault-entry-details")).toBeNull();
  await keyAction("Approved uses");
  expect(container.textContent).toContain("Fixture consumer");
  await click("Close");
  await keyAction("Edit details");
  expect([...container.querySelectorAll("input, textarea")].some(field => (field as HTMLInputElement | HTMLTextAreaElement).value === "Fixture description")).toBe(true);
  await click("Where keys are used");
  expect(slots).toHaveBeenCalledOnce();
});

it("mounts private forms only on demand and removes them when closed or locked", async () => {
  const { container, click, keyAction, publish } = await mount();
  await click("Add key");
  const field = container.querySelector<HTMLInputElement>('[data-semantic-id="vault-create-key"] input[type=password]');
  expect(field).not.toBeNull();
  await click("Hugging Face");
  expect(container.querySelector<HTMLInputElement>('input[placeholder="service.api_key"]')?.value).toBe("huggingface.api_key");
  expect(container.querySelector<HTMLInputElement>('input[name="hosts"]')?.value).toBe("");
  expect(container.querySelector("input[type=password]")).not.toBe(field);
  expect(slots).not.toHaveBeenCalled();
  await click("Cancel");
  expect(container.querySelector("input[type=password]")).toBeNull();
  await keyAction("Replace value");
  expect(container.querySelector(".vault-entry-details input[type=password]")).not.toBeNull();
  await click("Cancel");
  expect(container.querySelector("input[type=password]")).toBeNull();
  await click("Passkey");
  await click("Add passkey");
  expect(container.querySelector(".vault-hardware input[type=password]")).not.toBeNull();
  await act(async () => { publish("locked"); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelector('[data-semantic-id="vault-unlock"] input[type=password]')).not.toBeNull();
  expect(container.querySelector(".vault-hardware")).toBeNull();
  expect(container.textContent).not.toContain("example.key");
});
