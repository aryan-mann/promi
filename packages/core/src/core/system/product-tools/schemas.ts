import { MODEL_THINKING_LEVELS } from "@promi/runtime/models";
import { schema as s } from "@promi/runtime/native";
import type { z } from "zod";
import { promiUiInputSchema, NOTIFICATION_EVENTS, AUTOMATION_PROMPT_MAX_LENGTH, MAX_CHAT_RESOURCES, MAX_CHAT_RESOURCE_TITLE_LENGTH, MAX_CHAT_RESOURCE_DESCRIPTION_LENGTH, MAX_CHAT_RESOURCE_URI_LENGTH } from "@promi/protocol";
const text = (max: number, min = 1) => s.str({ minLength: min, maxLength: max });
const id = text(256);
const page = { offset: s.opt(s.int({ minimum: 0 })), limit: s.opt(s.int({ minimum: 1, maximum: 100 })) };
export const thinking = s.oneOf(MODEL_THINKING_LEVELS);
export const questions = s.obj({
  title: s.str({ minLength: 1, maxLength: 120, pattern: "\\S" }),
  questions: s.arr(s.obj({
    id: s.str({ minLength: 1, maxLength: 64, pattern: "^[A-Za-z][A-Za-z0-9_-]*$" }),
    kind: s.oneOf(["single", "multi", "text"]), question: text(1000), header: s.opt(text(256)),
    description: s.opt(text(1000, 0)), placeholder: s.opt(text(256, 0)),
    options: s.opt(s.arr(text(512), { minItems: 1, maxItems: 50 })),
  }), { minItems: 1, maxItems: 20 }),
});
/** One flat read surface over every thread; which fields apply depends on operation. */
export const threads = s.obj({
  operation: s.oneOf(["list", "search", "read"], { description: "list: threads, newest first, or ranked by query when given. search: text matches across threads, or inside conversation_id. read: visible messages of conversation_id, newest page first." }),
  query: s.opt(s.str({ minLength: 1, maxLength: 1000, description: "list: rank by title and description. search: required." })),
  conversation_id: s.opt(s.str({ minLength: 1, maxLength: 256, description: "read: required. search: limit to this thread. A subagent's name (from subagents) reads that subagent, including its tool calls and results." })),
  conversation_ids: s.opt(s.arr(s.str({ minLength: 1, maxLength: 256 }), { minItems: 1, maxItems: 100, description: "list: just these threads (archived included); ids that don't exist come back under missing." })),
  limit: s.opt(s.int({ minimum: 1, maximum: 100, description: "How many results; for read, the newest N messages (default 20)." })),
  offset: s.opt(s.int({ minimum: 0, description: "Skip this many results; for read, page back from the newest." })),
  include_archived: s.opt(s.bool({ description: "list/search: include archived threads (default false)." })),
});
/** Main can organize other threads. Coordinator cleanup is separate from ordinary updates. */
export const thisThread = s.obj({
  operation: s.oneOf(["read", "update", "workers", "archive_workers", "restore_workers"], { description: "Coordinators: workers previews this project's threads and exclusions. Archive/restore only your own idle delegated background workers, with one user confirmation. No stopping, deletion or acceptance." }),
  worker_ids: s.opt(s.arr(id, { minItems: 1, maxItems: 50, uniqueItems: true, description: "Required for archive_workers and restore_workers. Optional filter for workers. Explicit IDs only." })),
  offset: s.opt(s.int({ minimum: 0, maximum: 1000000, description: "workers only: next page of 50." })),
  conversation_id: s.opt(s.str({ minLength: 1, maxLength: 256, description: "Main Chat: organize another thread. Parents and coordinators: only for delegated visibility. For coordinator cleanup use worker_ids instead." })),
  title: s.opt(text(120)), description: s.opt(text(1000, 0)), emoji: s.opt(text(32)),
  archived: s.opt(s.bool()),
  visibility: s.opt(s.oneOf(["foreground", "background"], { description: "Change a delegated thread only when the human asks. Cannot override their own choice." })),
  project_id: s.opt(s.nullable(s.str({ minLength: 1, maxLength: 256, description: "Move into this active project when the user asks; null leaves the project." }))),
  snooze_seconds: s.opt(s.int({ minimum: 0, maximum: 31536000, description: "Hide from attention for this long; 0 clears the snooze." })),
  links: s.opt(s.arr(s.obj({ title: text(MAX_CHAT_RESOURCE_TITLE_LENGTH), description: text(MAX_CHAT_RESOURCE_DESCRIPTION_LENGTH), uri: text(MAX_CHAT_RESOURCE_URI_LENGTH) }), { maxItems: MAX_CHAT_RESOURCES, description: "Replaces the complete list of live work links. Read first; do not re-add links the user removed." })),
});
export const notify = s.obj({
  to: s.oneOf(["chat", "parent", "project", "new"], { description: "chat: an existing thread (chat_id). parent: this sub-thread's parent. project: this project's coordinator. new: start a new thread whose first message is content." }),
  chat_id: s.opt(id),
  title: s.str({ minLength: 1, maxLength: 120, description: "Human-facing title: briefly state the outcome or purpose without instructions to the receiving agent." }),
  summary: s.opt(s.str({ minLength: 1, maxLength: 2_000, description: "Existing chats only: optional plain-language note for the human. Omit rather than copying agent instructions, internal output, or secrets." })),
  content: s.str({ minLength: 1, maxLength: 60_000, description: "Context or instructions for the receiving agent, not shown in the notification. For to=new, this is the first message." }),
  urgent: s.opt(s.bool()),
  event: s.opt(s.oneOf(NOTIFICATION_EVENTS, { description: "parent/project only. info (default) is passive; progress batches; ready (work available for integration, not acceptance) and blocker request prompt review. completion is for authorized final reports." })),
  autostart: s.opt(s.bool({ description: "new: start working immediately (default false)." })),
  visibility: s.opt(s.oneOf(["foreground", "background"], { description: "new: background by default. Choose foreground only if the human wants to follow or steer it directly." })),
  subthread: s.opt(s.bool({ description: "new: nest it under this thread." })),
  project_id: s.opt(s.str({ minLength: 1, maxLength: 256, description: "new: create it as a thread of this active project." })),
});
// A closed, flat object works with providers that cannot accept top-level unions or
// recursive refs. The protocol checks variant-specific fields and every child.
const uiTypes = ["app", "jsx", "preset", "image", "file", "markdown", "row", "column"] as const;
export const promiUi = s.obj({
  type: s.oneOf([...uiTypes, "list", "describe"]),
  name: s.opt(s.str({ description: "preset or describe: preset name from list." })),
  path: s.opt(s.str({ description: "app, image or file: absolute local path. Apps use .tsx, .jsx or .html." })),
  source: s.opt(s.str({ description: "jsx: inline JSX/TSX with a default-exported React component.", maxLength: 120_000 })),
  args: s.opt(s.map(s.unknown(), { description: "app, jsx or preset: JSON object passed as the args prop. Use describe for preset arguments." })),
  title: s.opt(s.str({ description: "app, jsx or preset: short heading.", maxLength: 120 })),
  height: s.opt(s.int({ description: "app, jsx or preset: height in pixels.", minimum: 80, maximum: 900 })),
  images: s.opt(s.arr(text(4096), { description: "app, jsx or preset: absolute local image paths.", maxItems: 24 })),
  tools: s.opt(s.arr(text(128), { description: "app, jsx or preset: tools to request. Each invocation requires approval.", maxItems: 12 })),
  caption: s.opt(s.str({ description: "image or file: optional caption.", maxLength: 500 })),
  text: s.opt(s.str({ description: "markdown: text to display.", maxLength: 32_000 })),
  children: s.opt(s.arr(s.obj({ type: s.oneOf(uiTypes) }, { open: true }), {
    description: "row or column: display nodes with the same fields as above. No list or describe children.",
    minItems: 1, maxItems: 12,
  })),
});

// Skip unrelated union alternatives (e.g. “expected list” for a missing JSX source).
function uiProblem(issues: z.core.$ZodIssue[], prefix: PropertyKey[] = []): string {
  const issue = issues[0];
  if (!issue) return "Check the display type and required fields";
  const path = [...prefix, ...issue.path];
  if (issue.code === "invalid_union" && issue.errors.length) {
    const branch = issue.errors.find(errors => !errors.some(error => error.path.length === 1 && error.path[0] === "type"));
    if (branch) return uiProblem(branch, path);
    return [...path, "type"].join(".") + `: expected ${uiTypes.join(", ")}${path.length ? "" : ", list or describe"}`;
  }
  return path.length ? `${path.map(String).join(".")}: ${issue.message}` : issue.message;
}

export function parsePromiUi(input: unknown) {
  const parsed = promiUiInputSchema.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid promi_ui input: ${uiProblem(parsed.error.issues).slice(0, 500)}. Correct the input and retry.`);
  return parsed.data;
}

export const present = s.obj({
  kind: s.oneOf(["file", "review"], { description: "file: open a file or folder. review: open a local Git review of a repository." }),
  path: text(4096),
});
const settingKey = text(160);
/** Settings, plugins and private keys: one surface, every change approved by the user. */
export const settings = s.union([
  s.obj({ kind: s.lit("search"), query: s.opt(text(500, 0)) }),
  s.obj({ kind: s.lit("describe"), key: settingKey }),
  s.obj({ kind: s.lit("read"), key: settingKey, operation: s.opt(text(80)), input: s.opt(s.unknown()) }),
  s.obj({ kind: s.lit("update"), key: settingKey, operation: text(80), input: s.unknown(), revision: s.opt(s.int({ minimum: 0, description: "From describe" })) }),
  s.obj({ kind: s.lit("authorize_plugin"), key: settingKey, field: s.lit("apiKey"), revision: s.opt(s.int({ minimum: 0, description: "From describe" })) }),
  s.obj({ kind: s.lit("request_secret"), key: text(160), purpose: s.opt(text(300, 0)), replace: s.opt(s.bool()) }),
]);
const trigger = s.union([
  s.obj({ kind: s.lit("manual") }),
  s.obj({ kind: s.lit("schedule"), cron: text(200), timezone: s.opt(text(200)) }),
]);
const model = s.obj({ provider: text(128), id: text(256) });
const summary = s.str({ minLength: 1, maxLength: 2000, pattern: "\\S" });
const aid = text(128);
const apage = { limit: s.opt(s.int({ minimum: 1, maximum: 50 })), offset: s.opt(s.int({ minimum: 0, maximum: 1000000 })) };
/** One tool for saved automations: each run always starts a fresh chat. */
export const automations = s.union([
  s.obj({ kind: s.lit("list"), query: s.opt(text(200, 0)), ...apage }),
  s.obj({ kind: s.lit("read"), id: aid }), s.obj({ kind: s.lit("history"), id: aid, ...apage }),
  s.obj({ kind: s.lit("create"), confirmationSummary: summary, automation: s.obj({
    name: text(120), trigger, prompt: text(AUTOMATION_PROMPT_MAX_LENGTH), enabled: s.opt(s.bool()),
    runVisibility: s.opt(s.oneOf(["listed", "hidden"])), inputSchema: s.opt(s.map(s.unknown())),
    model: s.opt(model), thinkingLevel: s.opt(thinking),
  }) }),
  s.obj({ kind: s.lit("update"), id: aid, revision: s.int({ minimum: 1 }), confirmationSummary: summary, changes: s.obj({
    name: s.opt(text(120)), enabled: s.opt(s.bool()), trigger: s.opt(trigger), prompt: s.opt(text(AUTOMATION_PROMPT_MAX_LENGTH)),
    runVisibility: s.opt(s.oneOf(["listed", "hidden"])), inputSchema: s.opt(s.nullable(s.map(s.unknown()))),
    model: s.opt(model), thinkingLevel: s.opt(thinking),
  }) }),
  s.obj({ kind: s.lit("delete"), id: aid, revision: s.int({ minimum: 1 }) }),
  s.obj({ kind: s.lit("run"), id: aid, arguments: s.opt(s.map(s.unknown())) }),
]);
const pluginName = s.str({ minLength: 1, maxLength: 48, pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$" });
export const plugins = s.union([
  s.obj({ kind: s.lit("inspect") }),
  s.obj({ kind: s.lit("diagnostics"), plugin: s.opt(text(128)), attempt: s.opt(text(36)) }),
  s.obj({ kind: s.lit("scaffold"), name: pluginName, directory: s.opt(text(4096)), displayName: s.opt(text(200)), description: s.opt(text(500)) }),
  s.obj({ kind: s.lit("prepare"), source: text(4096) }),
  s.obj({ kind: s.oneOf(["activate", "rollback", "restore", "remove"]), plugin: pluginName }),
]);
