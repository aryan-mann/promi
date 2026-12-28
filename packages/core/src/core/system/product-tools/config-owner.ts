import { z } from "zod";
import * as P from "@promi/protocol";
import { startBackgroundPublication } from "@promi/runtime";
import { revokeSettingsPluginApproval, settingsPluginActivation } from "../plugins/code-consent.js";
import { bg, rowIdentity } from "./state.js";
import { personalizationConfig, personalizationSchema } from "../../config/entries/personalization.js";
import { checkRevision, type DelegatedConfig, type PreparedConfigMutation } from "../../config/registry.js";
import { configValueRevision, snapshotReads } from "../../config/delegated.js";
import { resetStarterPolicy } from "../../security/tool-policies.js";
import { isProductJson } from "./data.js";
import type { NativeProductBindingsOptions } from "./bindings.js";
import type { ProductCall, ProductChange, ProductJson, ConfigRead, ConfigMutation } from "./tool-contracts.js";

type SettingsOwners = Pick<NativeProductBindingsOptions, "config" | "abortBash"> & {
  store: Pick<NativeProductBindingsOptions["store"], "get">;
  modelSettings: Pick<NativeProductBindingsOptions["modelSettings"], "isAllowed">;
  service: Pick<NativeProductBindingsOptions["service"],
    | "securitySettings" | "updateSecurityPolicies" | "native" | "lifecycle" | "hostNote"
    | "getUserInfo" | "updateUserInfo" | "assertModel" | "configureChat"
    | "pluginStates" | "pluginSettingsTarget" | "validatePluginConfiguration" | "queueChatChange" | "updatePlugin" | "listPluginContributions"
    | "describeChatTrustedDirectories" | "previewChatTrustedDirectories" | "modifyChatTrustedDirectories">;
};

interface Plan {
  confirmation: ProductChange["confirmation"];
  commit(): unknown;
}
type Setting = DelegatedConfig<Plan | Promise<Plan>>;
const empty = z.object({}).strict();
const judgeUpdate = P.toolPolicyStateSchema.shape.judge;
const thinking = z.enum(P.ThinkingLevelSchema.anyOf.map(level => level.const));
const pluginValue = P.pluginStateSchema.pick({ enabled: true, preference: true, status: true, configuration: true })
  .extend({ problem: P.pluginStateSchema.shape.message });
const folderAccess = z.object({
  workspaceDirectory: z.string(), artifactsDirectory: z.string(), chatWorkingDirectory: z.string(),
  implicitReadOnlyDirectories: z.array(z.string()),
  globalTrustedDirectories: z.array(P.trustedDirectoryGrantSchema),
  chatTrustedDirectories: z.array(P.trustedDirectoryGrantSchema),
}).strict();

function json(value: unknown): ProductJson {
  const result: unknown = JSON.parse(JSON.stringify(value));
  if (!isProductJson(result)) throw new Error("Non-JSON product configuration result");
  return result;
}

/** Bind current authority and live product owners. No setting is resolved outside this call's catalogue. */
export class NativeProductConfigOwner {
  constructor(private readonly o: SettingsOwners) {}

  private async current(call: ProductCall) { await call.revalidate(); call.assertCurrent(); }

  private catalogue(call: ProductCall) {
    const row = this.o.store.get(call.principal.chatId);
    if (!row) throw new Error("The chat is unavailable");
    const settings: Setting[] = [this.security(call)];
    if (row.kind === "chat") settings.push(this.chatSetting(call, "chat.model"), this.chatSetting(call, "chat.thinking"), this.trust(call));
    if (row.kind === "profile" && call.principal.role === "main") settings.push(this.personal());
    for (const plugin of this.o.service.pluginStates()) settings.push(this.plugin(call, plugin));
    return this.o.config.catalogue(settings, {
      signal: call.signal,
      documentPlan: prepared => this.document(prepared),
    });
  }

  async read(call: ProductCall, input: ConfigRead): Promise<ProductJson> {
    await this.current(call);
    const request = z.discriminatedUnion("action", [
      z.object({ action: z.literal("search"), query: z.string().optional() }),
      z.object({ action: z.literal("describe"), config: z.string() }),
      z.object({ action: z.literal("read"), config: z.string(), operation: z.string(), input: z.unknown().optional() }),
    ]).parse("action" in input ? input : { action: "search" });
    const catalogue = this.catalogue(call);
    if (request.action === "search") return json({ configs: catalogue.search(request.query) });
    const result = request.action === "describe" ? await catalogue.describe(request.config)
      : await catalogue.read(request.config, request.operation, request.input ?? {});
    await this.current(call);
    return json(result);
  }

  async prepare(call: ProductCall, input: ConfigMutation): Promise<ProductChange> {
    const { config, operation, expectedRevision, input: args } = structuredClone(input);
    await this.current(call);
    const plan = await this.catalogue(call).prepare(config, operation, args, expectedRevision);
    call.assertCurrent();
    // The binding confirms and consumes this exact object once. Never reconstruct it at commit.
    if (plan.confirmation.details) Object.freeze(plan.confirmation.details);
    return { confirmation: Object.freeze(plan.confirmation), commit: async actor => {
      if (actor !== call) throw new Error("Configuration plan belongs to another call");
      await this.current(call);
      call.assertCurrent();
      return json(await plan.commit());
    } };
  }

  private document(prepared: PreparedConfigMutation): Plan {
    // Native Bash reads folder access and credential routes on every call, so refreshing credentials
    // needs nothing more; running commands are stopped after the change so none straddles both.
    const unsupported = prepared.effects.filter(effect => effect !== "abort-bash" && effect !== "refresh-credentials");
    if (unsupported.length) throw new Error(`This change can't be applied here yet: ${unsupported.join(", ")}`);
    const confirmation = {
      title: prepared.confirmation?.title ?? "Change this setting?",
      message: prepared.confirmation?.message ?? "Every model update, including a no-op, requires approval.",
      details: { label: "Exact revision and value", format: "json" as const, content: JSON.stringify(prepared, null, 2) },
    };
    return { confirmation, commit: () => {
      const result = this.o.config.commitConfigMutation(prepared);
      if (prepared.effects.includes("abort-bash")) this.o.abortBash?.();
      return result;
    } };
  }

  private security(call: ProductCall): Setting {
    const policies = (value: unknown) => P.securitySettingsStateSchema.parse(value).policies;
    return {
      key: "core.security", title: "Tool policies and judge", schemaVersion: 1,
      description: "Active tool policies, Safety checks and effective judge settings.",
      keywords: ["security", "rules", "classifier", "policy"],
      snapshot: () => {
        const value = this.o.service.securitySettings();
        return { revision: value.policies.revision, value };
      },
      reads: snapshotReads(P.securitySettingsStateSchema),
      mutations: {
        set_judge: {
          description: "Change the security judge settings", inputSchema: judgeUpdate,
          prepare: ({ value }, input) => {
            const previous = policies(value), update = judgeUpdate.parse(input);
            const fallback = update.fallbackModel;
            if (fallback) {
              const slash = fallback.indexOf("/");
              if (!this.o.modelSettings.isAllowed(fallback.slice(0, slash), fallback.slice(slash + 1))) throw new Error("Choose an enabled chat model.");
            }
            return this.policyChange(call, "Change the security judge?", { ...previous, judge: { ...previous.judge, ...update } });
          },
        },
        reset_decision_checks: {
          description: "Restore Promi’s Safety checks", inputSchema: empty,
          prepare: ({ value }) => this.policyChange(call, "Restore Promi’s Safety checks?", resetStarterPolicy(policies(value), "promi:decision-checks")),
        },
      },
    };
  }

  private policyChange(call: ProductCall, title: string, next: P.ToolPolicyState): Plan {
    return {
      confirmation: { title, message: "Review the exact security setting before approving.",
        details: { label: "Proposed security settings", format: "json", content: JSON.stringify(next, null, 2) } },
      commit: async () => {
        const { rootTaskId, chatId } = call.principal;
        const row = this.o.store.get(chatId);
        if (!row) throw new Error("The chat is unavailable");
        const identity = rowIdentity(row);
        const tasks = await this.o.service.native.engine.inspect(bg);
        const reply = tasks.tasks.find(({ record }) => record.id === rootTaskId && record.conversationId === call.principal.conversationId)?.record;
        if (!reply) throw new Error("The original reply is unavailable");
        checkRevision("core.security", this.o.service.securitySettings().policies.revision, next.revision);
        call.assertCurrent();
        const note = (title: string, message: string) => void this.o.service.hostNote(chatId, title, message).catch(() => {});
        // The security update itself invalidates the original call's policy proof.
        // Let that exact reply settle before saving the approved revision.
        startBackgroundPublication(async () => {
          const stopped = await this.o.service.native.engine.waitForTask(reply.id, bg);
          const currentRow = this.o.store.get(chatId);
          if (stopped.state.outcome.status !== "completed" || !currentRow || rowIdentity(currentRow) !== identity) throw new Error("The original reply ended before the settings change could finish.");
          this.o.service.lifecycle.assertAdmission();
          this.o.service.updateSecurityPolicies(next);
        }, () => note("Security settings updated", "Your changes are saved."),
        () => note("Security settings weren’t changed", "Review the current settings and try again."));
        return { status: "approved", message: "Approved and pending. Promi will post the outcome here." };
      },
    };
  }

  private personal(): Setting {
    return {
      key: personalizationConfig.key, title: personalizationConfig.title, schemaVersion: personalizationConfig.schemaVersion,
      description: personalizationConfig.description, keywords: personalizationConfig.keywords,
      snapshot: () => {
        const value = this.o.service.getUserInfo();
        return { revision: configValueRevision(value.revision), value };
      },
      reads: snapshotReads(P.userInfoFileSchema),
      mutations: {
        replace: {
          description: "Replace the complete notes", inputSchema: personalizationSchema,
          prepare: ({ value }, input) => {
            const before = P.userInfoFileSchema.parse(value);
            const { content } = personalizationSchema.parse(input);
            if (content === before.content) throw new Error("The notes already say that");
            return {
              confirmation: { title: "Update what Promi knows about you?", message: "Save only facts or preferences you stated or confirmed. Check that your own text is kept.",
                details: { label: "Proposed notes (the complete file)", format: "text", content } },
              commit: () => this.o.service.updateUserInfo({ content, revision: before.revision }),
            };
          },
        },
      },
    };
  }

  private plugin(call: ProductCall, plugin: P.PluginState): Setting {
    const properties = Object.fromEntries(Object.entries(plugin.configurationSchema?.properties ?? {}).map(([name, property]) =>
      [name, property.type === "string" && property.format === "secret-ref"
        ? { ...property, description: `${property.description ? `${property.description} ` : ""}${name === "apiKey"
          ? 'Use settings kind authorize_plugin for private key selection and host approval, or configure with "" to clear.'
          : 'A saved reference only. Configuring a reference does not authorize use.'} Never supply a secret.` }
        : property]));
    const mutations: Record<string, Setting["mutations"][string]> = {};
    if (plugin.canDisable) {
      mutations.enable = { description: "Turn on this plugin", inputSchema: empty,
        prepare: () => this.pluginChange(call, plugin, { preference: "enabled" }, `Turn on ${plugin.name}?`) };
      mutations.disable = { description: "Turn off this plugin", inputSchema: empty,
        prepare: () => this.pluginChange(call, plugin, { preference: "disabled" }, `Turn off ${plugin.name}?`) };
    }
    if (Object.keys(properties).length) {
      const schema = P.pluginUpdateSchema.shape.configuration.unwrap();
      mutations.configure = {
        description: "Change one or more declared plugin settings", inputSchema: schema,
        inputDescription: { type: "object", additionalProperties: false, properties, minProperties: 1 },
        prepare: (_, input) => {
          const values = schema.parse(input);
          if (!Object.keys(values).length) throw new Error("Nothing to change");
          for (const name of Object.keys(values)) {
            if (!Object.hasOwn(properties, name)) throw new Error(`${plugin.name} has no setting ${name}`);
            const property = properties[name];
            if (name === "apiKey" && property?.type === "string" && property.format === "secret-ref" && values[name] !== "") {
              throw new Error(`Choose a key separately with settings kind authorize_plugin, key plugin.${plugin.id}, field ${name}.`);
            }
          }
          this.o.service.validatePluginConfiguration(plugin.id, values);
          return this.pluginChange(call, plugin, { configuration: values }, `Change ${plugin.name} settings?`);
        },
      };
    }
    return {
      key: `plugin.${plugin.id}`, title: plugin.name, schemaVersion: 1, enabled: plugin.enabled,
      description: `${plugin.description}${plugin.documentation ? ` Setup and usage: ${plugin.documentation}` : ""} Each chat picks up settings on its next turn. Loading code or changing tools can take longer.`,
      keywords: [plugin.category, "plugin", "add-on"],
      snapshot: () => pluginSnapshot(plugin), reads: snapshotReads(pluginValue), mutations,
    };
  }

  private pluginChange(call: ProductCall, plugin: P.PluginState, update: P.PluginUpdate, title: string): Plan {
    const before = pluginSnapshot(plugin);
    const target = update.preference === "enabled" ? this.o.service.pluginSettingsTarget(plugin.id) : undefined;
    const recheck = () => {
      const current = this.o.service.pluginStates().find(candidate => candidate.id === plugin.id);
      if (!current || pluginSnapshot(current).revision !== before.revision ||
          (target && this.o.service.pluginSettingsTarget(plugin.id).identity !== target.identity)) throw new Error(`${plugin.name} changed during approval; ask again`);
    };
    const message = update.preference === "enabled" ? "Any code it includes runs with your account's access. Loading new tools may need to wait for running work." : update.preference === "disabled" ? "This stops new calls immediately. It can’t undo actions already sent." : "Each chat picks up the change on its next turn. Changes to the tool list may need to wait for running work.";
    return { confirmation: { title, message,
      details: { label: "Change", format: "json", content: JSON.stringify({ plugin: plugin.id, ...update, ...(target && { source: target.identity }) }, null, 2) } },
      commit: () => {
        recheck();
        call.assertCurrent();
        // Publication runs outside native tasks. A registry change may need to drain the asking turn.
        this.o.service.queueChatChange(call.principal.chatId, plugin.name, async () => {
          recheck();
          if (update.preference === "disabled") revokeSettingsPluginApproval(plugin.id);
          const apply = () => this.o.service.updatePlugin(plugin.id, update, { waitForApply: true });
          const state = await (target ? settingsPluginActivation.run(target, apply) : apply());
          if (state.message && !state.enabled && update.preference !== "disabled") {
            return { title: `${state.name} is unavailable`, content: "Promi couldn't activate this extension. Ask me to check it before retrying." };
          }
          const title = update.preference === "enabled" ? `${state.name} is on`
            : update.preference === "disabled" ? `${state.name} is off` : `${state.name} settings updated`;
          const panel = state.enabled && this.o.service.listPluginContributions().contributions.some(c => c.plugin === plugin.id && c.kind === "threadPanel");
          const message = update.preference === "enabled" ? "Ready to use."
            : update.preference === "disabled" ? "You can ask me to turn it back on." : "Your new settings are saved.";
          return { title, content: panel ? `${message} Open it from Canvas → +.` : message };
        }, { operation: "settings", plugin: plugin.id });
        return { status: "approved", plugin: plugin.id, message: "Approved and pending. Promi will show progress here and wake this chat to review the result. Tell the user the change is pending." };
      } };
  }

  private trust(call: ProductCall): Setting {
    const chatId = call.principal.chatId;
    const snapshot = () => {
      const value = this.o.service.describeChatTrustedDirectories(chatId);
      return { revision: configValueRevision(value.chatTrustedDirectories), value };
    };
    return {
      key: "chat.trusted_directories", title: "This chat's folder access", schemaVersion: 1,
      description: "Folders this conversation's tools can use. modify adds or removes this chat's own folders (read or read-write); the workspace, artifacts, read-only tooling and global folders are shown but changed elsewhere.",
      keywords: ["directory", "trust", "access"], snapshot, reads: snapshotReads(folderAccess),
      mutations: {
        modify: {
          description: "Add or remove this chat's own folder grants", inputSchema: P.trustedDirectoryMutationSchema,
          prepare: ({ revision }, input) => {
            const mutation = P.trustedDirectoryMutationSchema.parse(input);
            const preview = () => this.o.service.previewChatTrustedDirectories(chatId, mutation);
            const prepared = preview();
            return {
              confirmation: { title: "Change this chat's folder access?", message: "Applies to this conversation only.",
                details: { label: "Folders added and removed", format: "json", content: JSON.stringify({ added: prepared.added, removed: prepared.removed }, null, 2) } },
              commit: () => {
                if (snapshot().revision !== revision || configValueRevision(preview()) !== configValueRevision(prepared)) throw new Error("Folder access changed during approval; ask again");
                call.assertCurrent();
                this.o.service.modifyChatTrustedDirectories(chatId, mutation);
                return this.catalogue(call).describe("chat.trusted_directories");
              },
            };
          },
        },
      },
    };
  }

  private chatSetting(call: ProductCall, key: "chat.model" | "chat.thinking"): Setting {
    const id = call.principal.chatId, isModel = key === "chat.model";
    const schema = z.object({ value: isModel ? z.string().min(3).max(500) : thinking }).strict();
    const snapshot = async () => {
      const agent = await (await this.o.service.native.conversation(id)).agent(bg);
      const value = isModel ? agent.model ? `${agent.model.provider}/${agent.model.modelId}` : "" : agent.thinkingLevel ?? "off";
      return { value, revision: configValueRevision(value), thinkingLevel: agent.thinkingLevel };
    };
    return {
      key, title: key, schemaVersion: 1, description: "This conversation only",
      keywords: isModel ? ["provider"] : ["effort"], snapshot, reads: snapshotReads(isModel ? z.string() : thinking),
      mutations: {
        set: {
          description: `Change ${key} for this conversation only`, inputSchema: schema,
          prepare: async ({ revision }, input) => {
            const { value } = schema.parse(input);
            const selection = isModel ? model(value) : undefined;
            const effort = isModel ? undefined : P.thinkingLevelSchema.parse(value);
            const validate = async () => {
              const current = await snapshot();
              checkRevision(key, current.revision, revision);
              this.o.service.assertModel(id, selection, effort ?? current.thinkingLevel);
            };
            await validate();
            return {
              confirmation: { title: `Change ${key}?`, message: "Applies to this conversation only, including when the value is unchanged.",
                details: { label: "Exact revision and value", format: "json", content: JSON.stringify({ revision, key, value }, null, 2) } },
              commit: async () => {
                await validate(); call.assertCurrent();
                await this.o.service.configureChat(id, selection, effort, () => call.assertCurrent());
                return this.catalogue(call).describe(key);
              },
            };
          },
        },
      },
    };
  }
}

export function pluginSnapshot(plugin: P.PluginState) {
  const value = { enabled: plugin.enabled, preference: plugin.preference, status: plugin.status,
    ...(plugin.message ? { problem: plugin.message } : {}), configuration: plugin.configuration ?? {} };
  return { value, revision: configValueRevision([value, plugin.source, plugin.canDisable, plugin.configurationSchema]) };
}

function model(ref: string): P.ModelRef {
  const slash = ref.indexOf("/"); if (slash <= 0 || slash === ref.length - 1) throw new Error("Expected provider/model");
  return { provider: ref.slice(0, slash), id: ref.slice(slash + 1) };
}
