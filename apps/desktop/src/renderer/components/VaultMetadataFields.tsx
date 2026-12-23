import { normalizeVaultKeyHost, vaultKeyHintsSchema } from "@promi/protocol";
import { useId } from "react";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";

/** Compatibility tags are suggestions, never approved uses. Hosts are where plugins may send the key. */
export function VaultMetadataFields({ description = "", hints = [], hosts = [] }: { description?: string; hints?: readonly string[]; hosts?: readonly string[] }) {
  const id = useId();
  return <div className="vault-form" data-semantic-id="vault-key-metadata-fields">
    <Label htmlFor={`${id}-description`}>Description (optional)</Label>
    <Input id={`${id}-description`} name="description" defaultValue={description} maxLength={2000} autoComplete="off" />
    <Label htmlFor={`${id}-hints`}>Compatibility hints (optional)</Label>
    <Input id={`${id}-hints`} name="hints" defaultValue={hints.join(", ")} maxLength={16100} autoComplete="off" spellCheck={false} placeholder="service.api_key, another.api_key" />
    <p className="vault-hint">Comma-separated names. Hints only suggest a key; they never grant access.</p>
    <Label htmlFor={`${id}-hosts`}>Allowed hosts</Label>
    <Input id={`${id}-hosts`} name="hosts" defaultValue={hosts.join(", ")} maxLength={8200} autoComplete="off" spellCheck={false} placeholder="api.example.com, *.example.com" />
    <p className="vault-hint">Plugins can send this key only to these hosts, over HTTPS. Empty means no plugin can use it.</p>
  </div>;
}

export function readVaultMetadataFields(form: HTMLFormElement): { description: string; hints: string[]; hosts: string[] } {
  const description = form.elements.namedItem("description");
  const hints = form.elements.namedItem("hints");
  const hostsInput = form.elements.namedItem("hosts");
  const typedHosts = hostsInput instanceof HTMLInputElement ? hostsInput.value.split(",").map((host) => host.trim()).filter(Boolean) : [];
  const hosts = typedHosts.map(normalizeVaultKeyHost);
  const badHost = typedHosts.find((_, index) => hosts[index] === undefined);
  if (badHost !== undefined) throw new Error(`"${badHost.slice(0, 100)}" isn't a host name. Use names like api.example.com or *.example.com.`);
  if (hosts.length > 32) throw new Error("Use at most 32 hosts.");
  const tags = hints instanceof HTMLInputElement ? hints.value.split(",").map((hint) => hint.trim()).filter(Boolean) : [];
  const parsed = vaultKeyHintsSchema.safeParse(tags);
  if (!parsed.success) throw new Error("Use valid key names for hints, separated by commas, without wildcards.");
  return { description: description instanceof HTMLInputElement ? description.value : "", hints: [...new Set(parsed.data)], hosts: [...new Set(hosts as string[])] };
}
