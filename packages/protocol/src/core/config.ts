import { z } from "zod";
import { modelSelectorSettingsSchema, modelSelectorSettingsUpdateSchema } from "../model-selector.js";
import { timezoneSchema } from "./internal.js";
import { DEFAULT_VOICE_SETTINGS, voiceSettingsSchema, voiceSettingsUpdateSchema } from "./voice.js";

/** Empty means "Same as chat"; otherwise an exact provider/model reference. */
export const compactionModelRefSchema = z
  .string()
  .max(500)
  .refine(
    (value) => value === "" || /^[^/\s]+\/\S+$/.test(value),
    "Use a provider/model reference, or leave it empty to use the chat's model",
  );
export const compactionThinkingSchema = z.enum([
  "inherit", "off", "minimal", "low", "medium", "high", "xhigh", "max",
]);
export type CompactionThinking = z.infer<typeof compactionThinkingSchema>;
export const DEFAULT_COMPACTION_MODEL_SETTINGS = { model: "", thinking: "inherit" } as const;
export const compactionModelSettingsSchema = z
  .object({
    model: compactionModelRefSchema,
    thinking: compactionThinkingSchema,
  })
  .strict();
export type CompactionModelSettings = z.infer<typeof compactionModelSettingsSchema>;
export const compactionModelSettingsUpdateSchema = z
  .object({
    model: compactionModelRefSchema.optional(),
    thinking: compactionThinkingSchema.optional(),
  })
  .strict()
  .refine(
    (update) => update.model !== undefined || update.thinking !== undefined,
    "Change the compaction model or its effort",
  );
export type CompactionModelSettingsUpdate = z.infer<typeof compactionModelSettingsUpdateSchema>;

/** A word or name dictation should spell right, and what it tends to be heard as instead. */
export const dictationHintSchema = z.object({
  text: z.string().trim().min(1).max(80),
  soundsLike: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
}).strict();
export type DictationHint = z.infer<typeof dictationHintSchema>;
export const DEFAULT_DICTATION_SETTINGS = { language: "en", vocabulary: [] } as const;
export const dictationSettingsSchema = z.object({
  /** ISO 639-1 code of the language people dictate in. */
  language: z.string().regex(/^[a-z]{2}$/, "Use a two-letter language code, such as en"),
  vocabulary: z.array(dictationHintSchema).max(200),
}).strict();
export type DictationSettings = z.infer<typeof dictationSettingsSchema>;
export const dictationSettingsUpdateSchema = z
  .object({
    language: dictationSettingsSchema.shape.language.optional(),
    vocabulary: dictationSettingsSchema.shape.vocabulary.optional(),
  })
  .strict()
  .refine(
    (update) => update.language !== undefined || update.vocabulary !== undefined,
    "Change the dictation language or vocabulary",
  );
export type DictationSettingsUpdate = z.infer<typeof dictationSettingsUpdateSchema>;

/** Tools a subagent type may list. Children use the same registrations as chats; their grant,
 * not a wrapped copy, limits what each call can reach. Bash, dialogs and child agents never are. */
export const SUBAGENT_CHILD_TOOLS = ["read", "ls", "grep_files", "find_files", "file_info", "write", "edit"] as const;
const SUBAGENT_WRITE_TOOLS: readonly string[] = ["write", "edit"];
export const subagentThinkingSchema = z.enum(["inherit", "off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const subagentTypeSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u, "Lowercase letters, digits and dashes"),
  enabled: z.boolean(),
  /** When to use this type; the parent model reads it in `subagents list`. */
  description: z.string().min(1).max(2000),
  /** The child's own instructions. */
  instructions: z.string().min(1).max(20000),
  /** "inherit" uses the calling chat's model, otherwise provider/model. */
  model: z.string().min(1).max(400),
  /** Effort; the nearest level the model supports is used. */
  thinking: subagentThinkingSchema,
  tools: z.array(z.enum(SUBAGENT_CHILD_TOOLS)).min(1).max(SUBAGENT_CHILD_TOOLS.length),
  /** The most a child of this type may do in its folders. Never more than the calling chat can. */
  folders: z.enum(["read", "read-write"]),
  /** required: the call must name the working folder. optional: defaults to the calling chat's folder. */
  workspace: z.enum(["required", "optional"]),
  /** Only one running child (of any chat) may use the working folder at a time. */
  exclusiveWorkspace: z.boolean(),
}).strict().superRefine((type, ctx) => {
  if (new Set(type.tools).size !== type.tools.length) ctx.addIssue({ code: "custom", message: "Tools must be unique", path: ["tools"] });
  if (type.folders !== "read-write" && type.tools.some(tool => SUBAGENT_WRITE_TOOLS.includes(tool))) {
    ctx.addIssue({ code: "custom", message: "write and edit need folders: read-write", path: ["tools"] });
  }
  if (type.model !== "inherit" && !/^[^/\s]+\/\S+$/u.test(type.model)) ctx.addIssue({ code: "custom", message: "Expected inherit or provider/model", path: ["model"] });
});
export type SubagentType = z.infer<typeof subagentTypeSchema>;
export const subagentsSettingsSchema = z.object({ types: z.array(subagentTypeSchema).max(32) }).strict().superRefine((value, ctx) => {
  const names = value.types.map(type => type.name);
  if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", message: "Type names must be unique", path: ["types"] });
});
export type SubagentsSettings = z.infer<typeof subagentsSettingsSchema>;
/** Settings edits one type at a time: add or replace by name, or delete by name. */
export const subagentsSettingsUpdateSchema = z.union([
  z.object({ put: subagentTypeSchema }).strict(),
  z.object({ remove: z.string().min(1).max(40) }).strict(),
]);
export type SubagentsSettingsUpdate = z.infer<typeof subagentsSettingsUpdateSchema>;

export const productConfigSchema = z.object({
  timezone: timezoneSchema.optional(),
  sandbox: z.object({
    enabled: z.boolean().default(true),
    passGithubToken: z.boolean(),
  }),
  plugins: z.object({
    overrides: z.record(z.string().min(1).max(120), z.boolean()),
    configurations: z
      .record(
        z.string().min(1).max(120),
        z.record(
          z.string().min(1).max(120),
          z.union([z.string().max(1_000), z.number().finite(), z.boolean()]),
        ),
      )
      .default({}),
  }),
  models: z
    .object({
      providerOverrides: z.record(z.string().min(1).max(120), z.boolean()).default({}),
      modelOverrides: z.record(z.string().min(3).max(500), z.boolean()).default({}),
    })
    .default({ providerOverrides: {}, modelOverrides: {} }),
  modelSelector: modelSelectorSettingsSchema.default({ enabled: false, pairs: [] }),
  compaction: compactionModelSettingsSchema.default({ ...DEFAULT_COMPACTION_MODEL_SETTINGS }),
  dictation: dictationSettingsSchema.default({ language: DEFAULT_DICTATION_SETTINGS.language, vocabulary: [] }),
  voice: voiceSettingsSchema.default({ ...DEFAULT_VOICE_SETTINGS }),
  subagents: subagentsSettingsSchema.optional(),
});
export type ProductConfig = z.infer<typeof productConfigSchema>;

export const productConfigUpdateSchema = z
  .object({
    timezone: timezoneSchema.optional(),
    initializeTimezone: timezoneSchema.optional(),
    sandbox: z
      .object({
        enabled: z.boolean().optional(),
        passGithubToken: z.boolean().optional(),
      })
      .strict()
      .optional(),
    plugins: z
      .object({
        overrides: z.record(z.string().min(1).max(120), z.boolean()).optional(),
        configurations: z
          .record(
            z.string().min(1).max(120),
            z.record(
              z.string().min(1).max(120),
              z.union([z.string().max(1_000), z.number().finite(), z.boolean()]),
            ),
          )
          .optional(),
      })
      .strict()
      .optional(),
    models: z
      .object({
        providerOverrides: z.record(z.string().min(1).max(120), z.boolean()).optional(),
        modelOverrides: z.record(z.string().min(3).max(500), z.boolean()).optional(),
      })
      .strict()
      .optional(),
    modelSelector: modelSelectorSettingsUpdateSchema.optional(),
    compaction: compactionModelSettingsUpdateSchema.optional(),
    dictation: dictationSettingsUpdateSchema.optional(),
    voice: voiceSettingsUpdateSchema.optional(),
    subagents: subagentsSettingsUpdateSchema.optional(),
  })
  .strict()
  .refine(
    (update) =>
      update.timezone !== undefined ||
      update.initializeTimezone !== undefined ||
      update.sandbox?.enabled !== undefined ||
      update.sandbox?.passGithubToken !== undefined ||
      Object.keys(update.plugins?.overrides ?? {}).length > 0 ||
      Object.keys(update.plugins?.configurations ?? {}).length > 0 ||
      Object.keys(update.models?.providerOverrides ?? {}).length > 0 ||
      Object.keys(update.models?.modelOverrides ?? {}).length > 0 ||
      update.modelSelector !== undefined ||
      update.compaction !== undefined ||
      update.dictation !== undefined ||
      update.voice !== undefined ||
      update.subagents !== undefined,
    "At least one configuration field is required",
  );
export type ProductConfigUpdate = z.infer<typeof productConfigUpdateSchema>;

export const productConfigStateSchema = z.object({
  value: productConfigSchema,
  revisions: z.record(z.string(), z.number().int().nonnegative()).default({}),
  availability: z.object({
    githubToken: z.boolean(),
  }),
});
export type ProductConfigState = z.infer<typeof productConfigStateSchema>;

export const MAX_USER_INFO_CHARS = 262_144;
export const userInfoFileSchema = z
  .object({
    content: z.string().max(MAX_USER_INFO_CHARS),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type UserInfoFile = z.infer<typeof userInfoFileSchema>;

export const userInfoFileUpdateSchema = z
  .object({
    content: z.string().max(MAX_USER_INFO_CHARS),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type UserInfoFileUpdate = z.infer<typeof userInfoFileUpdateSchema>;
