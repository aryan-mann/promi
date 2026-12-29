import { z } from "zod";
import {
  messageComponentSchema,
  pluginPagePermissionsSchema,
  pluginReferencesSchema,
  speechOutputSetupSchema,
} from "@promi/protocol";

import { AGENT_PLUGIN_SCHEMA } from "./constants.js";

const manifestNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u);
const authorSchema = z
  .object({
    name: z.string().optional(),
    email: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();
export const manifestSchema = z
  .object({
    $schema: z.literal(AGENT_PLUGIN_SCHEMA),
    name: manifestNameSchema,
    version: z.string().optional(),
    description: z.string().optional(),
    author: authorSchema.optional(),
    homepage: z.string().optional(),
    repository: z.string().optional(),
    license: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    extensions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  })
  .strict();
export const manifestFields = new Set([
  "$schema",
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
]);

/**
 * A file in the plugin's `com.promi/` folder: `./com.promi/` then plain path segments, none of
 * them `.` or `..`, ending in `.extension`.
 */
export function promiFilePath(extension: string, flags = "u") {
  const segment = String.raw`(?!\.\.?(?:/|$))[A-Za-z0-9._-]+`;
  return z.string().min(13).max(1_000)
    .regex(new RegExp(String.raw`^\./com\.promi/(?:${segment}/)*${segment}\.${extension}$`, flags));
}

const contributionBase = {
  permissions: pluginPagePermissionsSchema.optional(),
  /** Stable within the plugin: users and settings refer to it. */
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
  title: z.string().min(1).max(60),
  /** A self-contained HTML file in the plugin's `com.promi/` folder. */
  entry: promiFilePath("html"),
  /** A boolean in the plugin's own `configuration` that turns this contribution on (true) or off. */
  enabledBy: z.string().min(1).max(120).optional(),
};
const relativeFileSchema = z.string().min(1).max(255)
  .regex(/^(?!\.\.?(?:\/|$))(?!.*\/\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u);
export const contributionSchema = z.discriminatedUnion("kind", [
  z.object({
    ...contributionBase,
    kind: z.literal("chatSurface"),
    // A full chat is not a canvas panel. It has no bound file or model/tool bridge.
    permissions: pluginPagePermissionsSchema.refine(p => p.capabilities.includes("channels") &&
      p.capabilities.every(c => c === "scripts" || c === "channels"), "Chat surfaces require only scripts and channels"),
  }).strict(),
  z.object({
    ...contributionBase,
    kind: z.literal("fileViewer"),
    /** File name endings this viewer opens, such as `.csv`; matched without regard to case. */
    fileSuffixes: z.array(z.string().regex(/^\.[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u)).min(1).max(20),
  }).strict(),
  z.object({
    ...contributionBase,
    kind: z.literal("threadPanel"),
    references: pluginReferencesSchema.optional(),
    /** The one file the panel shows and edits, relative to the chat's folder; no `.` or `..` parts. */
    file: relativeFileSchema,
    /** Tools whose calls in the transcript offer to open this panel (tool-linked UI). */
    tools: z.array(z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u)).min(1).max(32).optional(),
  }).strict(),
  z.object({
    ...contributionBase,
    kind: z.literal("sidebarEntry"),
    /** The one file the page shows and edits, relative to Main Chat's folder; no `.` or `..` parts. */
    file: relativeFileSchema,
  }).strict(),
]);

export const messageContributionSchema = messageComponentSchema.omit({ name: true, template: true, generation: true }).extend({
  kind: z.literal("messageComponent"),
  id: z.string().max(64).regex(/^[a-z][a-z0-9._-]*$/u),
  entry: promiFilePath("xml"),
  enabledBy: z.string().min(1).max(120).optional(),
}).strict();

/**
 * A composer button. Not a page: Promi collects `input` (nothing, a recording, a picked file or
 * image, or the selected text), calls `tool` itself, and applies the tool's text as `result` says.
 * `tool` must be registered by this plugin, normally with Pi's `hidden` exposure. `input` and
 * `result` are read as strings so an unknown value skips only this action, with a clear problem.
 * A later `page` field may replace `tool` with a sandboxed popover; it is not accepted yet.
 */
export const composerActionContributionSchema = z.object({
  kind: z.literal("composerAction"),
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
  label: z.string().min(1).max(40),
  description: z.string().min(1).max(200).optional(),
  icon: z.string().min(1).max(40).optional(),
  input: z.string().min(1).max(40),
  tool: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u),
  result: z.string().min(1).max(40),
  accept: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
  languages: z.array(z.string().regex(/^[a-z]{2}$/u)).min(1).max(100).optional(),
  enabledBy: z.string().min(1).max(120).optional(),
}).strict();

/**
 * A voice for voice mode. Promi calls `tool` itself with `{ text, voice?, speed? }`, one sentence
 * at a time, and plays the WAV it returns. Like composer actions, the tool name never leaves core.
 */
export const speechOutputContributionSchema = z.object({
  kind: z.literal("speechOutput"),
  setup: speechOutputSetupSchema.omit({ setting: true, settingTitle: true, settingHidden: true }).optional(),
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
  label: z.string().min(1).max(40),
  description: z.string().min(1).max(200).optional(),
  tool: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u),
  enabledBy: z.string().min(1).max(120).optional(),
}).strict();

export const mcpLifecycleSchema = z.enum(["lazy", "eager", "keep-alive", "lazy-keep-alive"]);

export const collectionFileSchema = z.object({
  $schema: z.string().min(1).max(2_000).optional(),
  /** The name Settings shows for plugins from this collection, such as "Example plugins". */
  displayName: z.string().min(1).max(60),
}).strict();
