import { z } from "zod";

// Reference destinations are opaque names, never navigable URLs. Reserve host,
// browser and transport protocols even where Markdown would already drop them.
const reservedSchemes = new Set([
  "about", "app", "blob", "chrome", "chrome-extension", "content", "data", "devtools",
  "electron", "file", "filesystem", "ftp", "ftps", "http", "https", "intent", "irc", "ircs",
  "javascript", "mailto", "mcp", "promi", "resource", "skill", "sms", "ssh", "tel",
  "vbscript", "view-source", "ws", "wss", "xmpp",
]);
const referenceText = z.string().min(1).regex(/^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+$/u)
  .refine(text => text.trim() === text);

export const pluginReferencesSchema = z.object({
  scheme: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/u).refine(scheme => !reservedSchemes.has(scheme)),
  items: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/u),
    label: referenceText.max(100),
    description: referenceText.max(240).optional(),
  }).strict()).min(1).max(100).refine(items => new Set(items.map(item => item.id)).size === items.length,
    "Reference ids must be unique"),
}).strict();
export type PluginReferences = z.infer<typeof pluginReferencesSchema>;

/** A UI contribution of an enabled plugin (plugin host API 2). */
const pluginContributionBase = {
  plugin: z.string().min(1).max(128),
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(60),
  /** Digest of the entry document; a new value means clients must remount the view. */
  generation: z.string().regex(/^[a-f\d]{16}$/),
};
export const pluginContributionSchema = z.discriminatedUnion("kind", [
  z.object({ ...pluginContributionBase, kind: z.literal("chatSurface") }).strict(),
  z.object({
    ...pluginContributionBase,
    kind: z.literal("fileViewer"),
    fileSuffixes: z.array(z.string().min(2).max(33)).min(1).max(20),
  }).strict(),
  z.object({
    ...pluginContributionBase,
    kind: z.literal("threadPanel"),
    references: pluginReferencesSchema.optional(),
    /** Relative to the chat's folder. */
    file: z.string().min(1).max(255),
    /** Tools whose transcript entries offer to open this panel. */
    tools: z.array(z.string().min(1).max(128)).max(32),
  }).strict(),
  z.object({
    ...pluginContributionBase,
    kind: z.literal("sidebarEntry"),
    /** Relative to Main Chat's folder; the page opens in Main Chat's canvas. */
    file: z.string().min(1).max(255),
  }).strict(),
]);
export type PluginContribution = z.infer<typeof pluginContributionSchema>;
export const pluginContributionsSchema = z.object({ contributions: z.array(pluginContributionSchema) }).strict();
export const pluginContributionEntrySchema = z
  .object({
    plugin: z.string().min(1).max(128),
    id: z.string().min(1).max(64),
    html: z.string().max(1024 * 1024),
    generation: z.string().regex(/^[a-f\d]{16}$/),
  })
  .strict();
export type PluginContributionEntry = z.infer<typeof pluginContributionEntrySchema>;
/** App-wide stylesheets of enabled plugins, in load order (plugin id). */
export const pluginStylesheetsSchema = z.object({
  stylesheets: z.array(z.object({
    plugin: z.string().min(1).max(128),
    /** Digest of the CSS; a new value means clients must reload it. */
    generation: z.string().regex(/^[a-f\d]{16}$/),
  }).strict()),
}).strict();
export type PluginStylesheet = z.infer<typeof pluginStylesheetsSchema>["stylesheets"][number];
export const pluginStylesheetEntrySchema = z.object({
  plugin: z.string().min(1).max(128),
  css: z.string().max(256 * 1024),
  generation: z.string().regex(/^[a-f\d]{16}$/),
}).strict();
export type PluginStylesheetEntry = z.infer<typeof pluginStylesheetEntrySchema>;

/** What Promi collects before it calls a composer action's tool. */
export const COMPOSER_ACTION_INPUTS = ["none", "audio", "file", "image", "selection"] as const;
export const composerActionInputKindSchema = z.enum(COMPOSER_ACTION_INPUTS);
export type ComposerActionInputKind = z.infer<typeof composerActionInputKindSchema>;
/** What Promi does with the tool's text: insert it at the caret, replace the draft or selection, or send it. */
export const COMPOSER_ACTION_RESULTS = ["insert", "replace", "send"] as const;
export const composerActionResultKindSchema = z.enum(COMPOSER_ACTION_RESULTS);
export type ComposerActionResultKind = z.infer<typeof composerActionResultKindSchema>;
/** Icons a composer action may name; anything else shows a generic icon. */
export const COMPOSER_ACTION_ICONS = [
  "mic", "sparkles", "wand", "scissors", "quote", "file", "image", "paperclip", "clipboard",
  "languages", "calendar", "clock", "text", "list", "zap", "smile", "code", "search", "bot", "pen",
] as const;

/**
 * A button an enabled plugin adds to the composer. Promi collects `input`, calls the plugin's own
 * tool itself, and applies `result`; clients never learn the tool. `send` runs only once the user
 * has allowed that plugin to send messages (`sendAllowed`).
 */
export const composerActionSchema = z.object({
  plugin: z.string().min(1).max(128),
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(40),
  description: z.string().min(1).max(200).optional(),
  icon: z.string().min(1).max(40).optional(),
  input: composerActionInputKindSchema,
  result: composerActionResultKindSchema,
  /** File and image actions: accepted types, as in an `<input accept>` list. */
  accept: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
  /** Audio actions: ISO 639-1 codes the tool understands; absent means it does not say. */
  languages: z.array(z.string().regex(/^[a-z]{2}$/)).min(1).max(100).optional(),
  pluginName: z.string().min(1).max(200),
  sendAllowed: z.boolean(),
}).strict();
export type ComposerAction = z.infer<typeof composerActionSchema>;
export const composerActionsSchema = z.object({ actions: z.array(composerActionSchema).max(200) }).strict();

/** Dictation sends 16 kHz mono 16-bit PCM WAV, at most this long. */
export const DICTATION_SAMPLE_RATE = 16_000;
export const MAX_DICTATION_SECONDS = 300;
/** The WAV header plus the longest recording, with room for extra chunks. */
export const MAX_DICTATION_BYTES = 44 + DICTATION_SAMPLE_RATE * 2 * MAX_DICTATION_SECONDS + 4_096;
/** The largest file or image a composer action accepts. */
export const MAX_COMPOSER_ACTION_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_COMPOSER_DRAFT_CHARS = 200_000;
/** A run request's body limit: the largest base64 payload plus the draft. */
export const MAX_COMPOSER_ACTION_REQUEST_BYTES =
  Math.ceil((Math.max(MAX_DICTATION_BYTES, MAX_COMPOSER_ACTION_FILE_BYTES) * 4) / 3) + MAX_COMPOSER_DRAFT_CHARS * 4 + 64 * 1024;

/** The message box when the action ran: its text and selection (equal ends mean a caret). */
export const composerDraftSchema = z.object({
  text: z.string().max(MAX_COMPOSER_DRAFT_CHARS),
  selectionStart: z.number().int().nonnegative(),
  selectionEnd: z.number().int().nonnegative(),
}).strict().refine((draft) => draft.selectionStart <= draft.selectionEnd && draft.selectionEnd <= draft.text.length, "Invalid selection");
export type ComposerDraft = z.infer<typeof composerDraftSchema>;
const base64Schema = (max: number) => z.string().max(Math.ceil((max * 4) / 3) + 4).regex(/^[A-Za-z0-9+/]*={0,2}$/u);
const pickedFileSchema = {
  name: z.string().min(1).max(255),
  mimeType: z.string().max(255),
  data: base64Schema(MAX_COMPOSER_ACTION_FILE_BYTES),
};
/** What the client collected for one run. Audio is 16 kHz mono WAV; files carry their own name and type. */
export const composerActionInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("selection"), text: z.string().min(1).max(MAX_COMPOSER_DRAFT_CHARS) }).strict(),
  z.object({ kind: z.literal("audio"), data: base64Schema(MAX_DICTATION_BYTES) }).strict(),
  z.object({ kind: z.literal("file"), ...pickedFileSchema }).strict(),
  z.object({ kind: z.literal("image"), ...pickedFileSchema }).strict(),
]);
export type ComposerActionInput = z.infer<typeof composerActionInputSchema>;
/**
 * `voice`: voice mode sends what an audio action hears straight away, whatever its `result`. Promi
 * requires the user's send approval for that plugin, as for `send` actions.
 */
export const composerActionRunSchema = z.object({
  draft: composerDraftSchema,
  input: composerActionInputSchema,
  voice: z.literal(true).optional(),
}).strict();
export type ComposerActionRun = z.infer<typeof composerActionRunSchema>;
/** What came of one run: text to apply as `result` says, or nothing because the recording was silent. */
export const composerActionOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), text: z.string().max(MAX_COMPOSER_DRAFT_CHARS), result: composerActionResultKindSchema }).strict(),
  z.object({ status: z.literal("silent") }).strict(),
]);
export type ComposerActionOutcome = z.infer<typeof composerActionOutcomeSchema>;
/**
 * A voice an enabled plugin offers for voice mode. Promi sends it one sentence at a time and plays
 * the audio its tool returns; clients never learn the tool.
 */
/** First-use choice for an off-by-default speech output, saved through ordinary plugin settings. */
export const speechOutputSetupSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().min(1).max(1000),
  confirmLabel: z.string().min(1).max(40),
  setting: z.string().min(1).max(120),
  settingTitle: z.string().min(1).max(120),
  settingHidden: z.boolean().optional(),
}).strict();
export const speechOutputSchema = z.object({
  plugin: z.string().min(1).max(128),
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(40),
  description: z.string().min(1).max(200).optional(),
  pluginName: z.string().min(1).max(200),
  /** An offer, not a usable voice. Never synthesize until the setting is explicitly enabled. */
  setup: speechOutputSetupSchema.optional(),
}).strict();
export type SpeechOutput = z.infer<typeof speechOutputSchema>;
export const speechOutputsSchema = z.object({ outputs: z.array(speechOutputSchema).max(50) }).strict();
/** The most text Promi asks a speech output to say at once; voice mode sends a sentence or less. */
export const MAX_SPEECH_TEXT_CHARS = 1_000;
/** Speech audio is 16-bit PCM mono WAV at 8–48 kHz, at most this long per call. */
export const MAX_SPEECH_SECONDS = 60;
export const MIN_SPEECH_SAMPLE_RATE = 8_000;
export const MAX_SPEECH_SAMPLE_RATE = 48_000;
export const MAX_SPEECH_AUDIO_BYTES = 44 + MAX_SPEECH_SAMPLE_RATE * 2 * MAX_SPEECH_SECONDS + 4_096;
/** Empty `text` asks the output to get ready (load its model) without returning audio. */
export const speechRequestSchema = z.object({ text: z.string().max(MAX_SPEECH_TEXT_CHARS) }).strict();
export type SpeechRequest = z.infer<typeof speechRequestSchema>;
/** Voice mode turning on or off in one chat, so the next prompt can tell the model. */
export const voiceModeStateSchema = z.object({ on: z.boolean() }).strict();
export type VoiceModeState = z.infer<typeof voiceModeStateSchema>;
/** Where a thread panel's file is for one chat, and whether it exists yet. */
export const pluginPanelFileSchema = z.object({ path: z.string().min(1).max(4_096), exists: z.boolean() }).strict();
export type PluginPanelFile = z.infer<typeof pluginPanelFileSchema>;
