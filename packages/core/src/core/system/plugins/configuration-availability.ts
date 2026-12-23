import { parseVaultReference, resolveCredentialField, type PluginConfigurationSchema, type PluginState } from "@promi/protocol";

type Availability = NonNullable<PluginState["configurationAvailability"]>;
type ChoiceAvailability = Availability[string][string];

/** Passive only: no file access, subprocesses, credential validation or network requests. */
export function configurationAvailability(
  schema: PluginConfigurationSchema,
  env: Readonly<Record<string, string | undefined>>,
  configuration: Readonly<Record<string, string | number | boolean>> = {},
): Availability {
  const result = new Map<string, Availability[string]>();
  for (const [setting, property] of Object.entries(schema.properties)) {
    if (property.type !== "string" || !property.enumOptions) continue;
    const options = new Map<string, ChoiceAvailability>();
    const readyForAutomatic = new Map<string, boolean>();
    for (const [value, metadata] of Object.entries(property.enumOptions)) {
      if (metadata.autoFrom) continue;
      const credentialProperty = metadata.credentialSetting ? schema.properties[metadata.credentialSetting] : undefined;
      const reference = metadata.credentialSetting ? configuration[metadata.credentialSetting] : undefined;
      const resolved = metadata.credentialSetting ? resolveCredentialField(schema, configuration, metadata.credentialSetting) : undefined;
      const selectedChoice = configuration[setting] ?? property.default;
      const dependsOnChoice = credentialProperty?.type === "string" && credentialProperty.credentialTargets?.setting === setting;
      const configuredReference = credentialProperty?.type === "string" && credentialProperty.format === "secret-ref"
        && typeof reference === "string" && parseVaultReference(reference) !== undefined && resolved?.endpoint !== undefined
        && (!dependsOnChoice || selectedChoice === value);
      const environmentPresent = metadata.requiresEnv?.some(name => usableEnvironmentCredential(env[name])) ?? false;
      const requestable = metadata.requestCredential === true && credentialProperty?.type === "string" && credentialProperty.format === "secret-ref";
      const present = configuredReference || environmentPresent || requestable || (!metadata.requiresEnv && !metadata.credentialSetting);
      const message = metadata.disabledReason ?? (configuredReference
        ? "Vault reference configured; unlock, permission and account access are checked when used."
        : environmentPresent ? "Legacy environment key present; access and billing have not been validated."
        : requestable ? "Choose a Vault key when requested; nothing is sent before you approve its destination."
        : metadata.requiresEnv ? `Set ${metadata.requiresEnv.join(" or ")} privately in the Promi launch environment.`
        : metadata.credentialSetting ? "Choose a Vault key for this setting." : "Available.");
      options.set(value, { available: !metadata.disabledReason && present, message: message.slice(0, 500) });
      // A requestable option is configurable, not evidence for automatic routing. A single
      // reference whose destination depends on this selector cannot imply a provider identity.
      readyForAutomatic.set(value, !metadata.disabledReason && (environmentPresent || (configuredReference && !dependsOnChoice)));
    }
    for (const [value, metadata] of Object.entries(property.enumOptions)) {
      if (!metadata.autoFrom) continue;
      const boundToSelector = metadata.autoFrom.some(candidate => {
        const credential = property.enumOptions?.[candidate]?.credentialSetting;
        const field = credential ? schema.properties[credential] : undefined;
        const reference = credential ? configuration[credential] : undefined;
        return field?.type === "string" && field.credentialTargets?.setting === setting && typeof reference === "string" && reference !== "";
      });
      if (boundToSelector) {
        options.set(value, { available: false, message: "Select an explicit destination for the Vault key, or clear its reference before using automatic environment discovery." });
        continue;
      }
      const first = metadata.autoFrom.find(candidate => readyForAutomatic.get(candidate));
      options.set(value, { available: first !== undefined, message: first
        ? `Currently ${property.enumOptions[first]?.label ?? first}. ${options.get(first)?.message ?? "Available."}`.slice(0, 500)
        : "No supported provider key is available in the Promi launch environment." });
    }
    result.set(setting, Object.fromEntries(options));
  }
  return Object.fromEntries(result);
}

export function usableEnvironmentCredential(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 8192 &&
    !/[\r\n]/u.test(value) && !/^\$?\{?[A-Z][A-Z0-9_]*\}?$/u.test(value.trim());
}
