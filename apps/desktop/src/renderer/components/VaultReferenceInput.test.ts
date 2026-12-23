// @vitest-environment happy-dom
import type { VaultKeyList } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { vaultMetadataPrefix, vaultStatusOptions } from "../vault-query.js";
import { VaultReferenceInput } from "./VaultReferenceInput.js";

const connection = { serverId: "fixture", httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", token: "fixture" };
const update = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@promi/client", async original => ({ ...await original<typeof import("@promi/client")>(), canEnterVaultSecrets: () => true, updateVaultKeyMetadata: update,
  fetchVaultStatus: async () => ({ state: "unlocked", revision: 4, epoch: 2, hardwareEnrolled: false }), fetchVaultKeys: async () => ({ revision: 4, entries: [] }) }));
vi.mock("../app-state-query.js", async original => ({ ...await original<typeof import("../app-state-query.js")>(), useCoreConnection: () => connection }));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.unstubAllGlobals(); update.mockClear(); });

async function mount(hosts: string[], requiredHosts: string[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  cleanup.push(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); });
  client.setQueryData(vaultStatusOptions(connection, client).queryKey, { state: "unlocked", revision: 4, epoch: 2, hardwareEnrolled: false });
  const data: VaultKeyList = { revision: 4, entries: [{ id: "12345678-1234-4234-8234-123456789012", key: "reader.key", hosts,
    description: "Reader", hints: ["reader"], updatedAt: 0, usedBy: [] }] };
  client.setQueryData([...vaultMetadataPrefix(connection), "keys", 2], data);
  await act(async () => root.render(createElement(QueryClientProvider, { client },
    createElement(VaultReferenceInput, { value: "{{reader.key}}", onChange() {}, requiredHosts }))));
  return container;
}

it("says which needed hosts the chosen key doesn't allow, and adds them on request", async () => {
  const container = await mount(["r.example.com"], ["r.example.com", "api.example.com"]);
  const warning = container.querySelector('[data-semantic-id="vault-reference-missing-hosts"]');
  expect(warning?.textContent).toContain("This key isn't allowed on api.example.com");
  const allow = [...container.querySelectorAll("button")].find(button => button.textContent === "Allow on api.example.com");
  await act(async () => allow?.click());
  expect(update).toHaveBeenCalledWith(connection, "12345678-1234-4234-8234-123456789012",
    { description: "Reader", hints: ["reader"], hosts: ["r.example.com", "api.example.com"], expectedRevision: 4 });
});

it("shows nothing when the key's hosts (including *.) cover what's needed", async () => {
  const container = await mount(["*.example.com"], ["r.example.com", "api.example.com"]);
  expect(container.querySelector('[data-semantic-id="vault-reference-missing-hosts"]')).toBeNull();
});
