import { vaultKeyHostAllowed, vaultKeyHostsSchema, parseVaultReference } from "@promi/protocol";
import { assertProxyAuth } from "../../vault/plugin-proxy-http.js";
import { checkRevision } from "../../config/registry.js";
import type { NativeProductBindingsOptions } from "./bindings.js";
import { pluginSnapshot } from "./config-owner.js";
import type { ProductCall, ProductJson } from "./tool-contracts.js";

/** The model identifies a field, never the hosts, authentication method or key to grant.
 * The pending interaction owns the choice, scoped to this invocation and exact source. */
export async function authorizePluginKey(
  { service, interactions }: NativeProductBindingsOptions, call: ProductCall,
  input: { key: string; field: string; revision?: number }, current: () => Promise<void>,
): Promise<ProductJson> {
  await current();
  const { principal, signal } = call;
  if (!principal.interactive || principal.automation || principal.unattended || principal.role === "subagent") throw new Error("Open an interactive chat to approve access.");
  const lookup = () => service.pluginStates().find(p => `plugin.${p.id}` === input.key);
  const plugin = lookup();
  if (!plugin?.enabled) throw new Error("Turn the plugin on before choosing a key.");
  const { id, name } = plugin, { field } = input;
  const revision = pluginSnapshot(plugin).revision;
  checkRevision(input.key, revision, input.revision);
  if (field !== "apiKey") throw new Error("Only the plugin’s proxy API key can be approved in chat.");
  const binding = service.pluginKeyBinding(id, field);
  assertProxyAuth("query" in binding.auth ? binding.auth : { header: binding.auth.header, prefix: binding.auth.prefix ?? "" });
  const hosts = vaultKeyHostsSchema.parse(binding.hosts);
  if (new URL(binding.endpoint).port) throw new Error("Plugin keys require the default HTTPS port.");
  const recheck = () => {
    const active = lookup();
    if (!active?.enabled || pluginSnapshot(active).revision !== revision || service.pluginKeyBinding(id, field).approvalContext !== binding.approvalContext) {
      throw new Error("The plugin changed. Review its key permissions again.");
    }
  };
  const choice = await interactions.request({ kind: "credential_select", sessionId: principal.chatId, details: {
    pluginId: id, field, title: binding.title, destination: binding.endpoint, keyHints: [...binding.keyHints],
    ...(binding.reference ? { reference: binding.reference } : {}), access: { hosts, auth: binding.auth },
  } }, signal);
  await current();
  if (choice.status === "cancelled") return { status: "cancelled", message: "The user declined plugin access." };
  const { selection, hostApproval } = choice;
  const vault = await service.vault.status();
  if (!hostApproval || vault.state !== "unlocked" || vault.vaultId !== hostApproval.vaultId || vault.epoch !== hostApproval.epoch) {
    throw new Error("Vault locked or changed. Review key access again.");
  }
  const list = await service.vault.list();
  const entry = list.entries.find(item => item.id === selection.entryId && item.key === parseVaultReference(selection.reference));
  if (!entry || list.revision !== selection.revision) throw new Error("The key changed. Review it again.");
  const missing = hosts.filter(host => !vaultKeyHostAllowed(entry.hosts, host));
  if (!vaultKeyHostsSchema.safeParse([...entry.hosts, ...missing]).success) throw new Error("This key cannot allow more hosts. Choose a different key.");
  await current(); recheck(); call.assertCurrent();
  // Reauthorizing an unchanged reference is only a private Vault mutation. No plugin
  // publication, global reload or optimistic 'saved' message is necessary.
  if (binding.reference === selection.reference) {
    await service.bindPluginKey(binding, selection, { hostApproval, signal, assertCurrent: () => call.assertCurrent() });
    await current(); recheck();
    return { status: "ready", plugin: id, field, hosts, message: "Vault access verified locally. No network request was made." };
  }
  const update = { configuration: { [field]: selection.reference }, credentialSelections: {
    [field]: { ...selection, consumer: binding.approvalContext, endpoint: binding.endpoint },
  } };
  service.validatePluginConfiguration(id, update.configuration);
  service.queueChatChange(principal.chatId, name, async () => {
    recheck();
    await service.updatePlugin(id, update, { waitForApply: true, approvedKey: { field, hostApproval } });
    return { title: `${name} key approved`, content: "Vault access is ready. No account request was made to check it." };
  }, { operation: "settings", plugin: id });
  return { status: "approved", plugin: id, field, hosts, message: "Pending. Wait for the plugin’s result in this chat before using it." };
}
