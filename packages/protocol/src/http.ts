import { z } from "zod";
import { editQueuedMessageSchema, reorderPendingWorkSchema, sendQueuedMessagesSchema } from "./chat.js";
import * as s from "./core.js";
import { designCommentsInputSchema, designCommentsResultSchema } from "./design-comments.js";
import * as apps from "./runtime-apps.js";
import * as pages from "./plugin-pages.js";
import * as security from "./tool-policies.js";
import { deferredWaitCancelInputSchema, deferredWaitCancelResultSchema, deferredWaitListResponseSchema } from "./deferred-waits.js";

/** Each placeholder is one nonempty path segment. Match before decoding, so %2F stays in its ID. */
type Ids<Path extends string> = Path extends `${string}:${infer Rest}` ? [string, ...Ids<Rest>] : [];
export interface HttpEndpoint<Input, Output, Params extends string[] = string[]> {
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Encoded captures, in the same order as path(). */
  match(method: string | undefined, pathname: string | undefined): Params | undefined;
  path(...ids: Params): string;
  readonly body: z.ZodType<Input>;
  readonly hasBody: boolean;
  readonly result: z.ZodType<Output>;
  readonly status: 200 | 201 | 202 | 204;
}

const noContent = z.void();
const noBody = z.undefined();
function endpoint<Path extends `/app/${string}`, Output, Input = undefined>(
  method: HttpEndpoint<Input, Output>["method"], path: Path,
  body: z.ZodType<Input>, result: z.ZodType<Output>, status: 200 | 201 | 202 = 200,
): HttpEndpoint<Input, Output, Ids<Path>> {
  const parts = path.split(/:\w+/);
  const literal = parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`^${literal.join("([^/]+)")}$`);
  const hasArity = (ids: string[]): ids is Ids<Path> => ids.length === parts.length - 1;
  return {
    method, body, result, hasBody: !(body instanceof z.ZodUndefined),
    status: result instanceof z.ZodVoid ? 204 : status,
    match(verb, pathname) {
      if (verb !== method || !pathname) return undefined;
      const ids = pattern.exec(pathname)?.slice(1);
      return ids && hasArity(ids) ? ids : undefined;
    },
    path(...ids) {
      if (!hasArity(ids)) throw new Error(`Wrong number of IDs for ${path}`);
      let index = 0;
      return path.replace(/:\w+/g, () => encodeURIComponent(ids[index++]!));
    },
  };
}

const session = "/app/sessions/:session";
const comments = `${session}/review-comments`;
const files = `${session}/files`;
const project = "/app/projects/:project";
const ack = z.object({ id: z.string() });

export const designCommentsHttp = endpoint("POST", `${session}/design-comments`, designCommentsInputSchema, designCommentsResultSchema);

export const reviewHttp = {
  pullRequest: endpoint("POST", `${session}/review-pull-request`, s.reviewPullRequestRequestSchema, s.reviewPullRequestResultSchema),
  fileDiff: endpoint("POST", `${session}/review-diff/file`, s.reviewFileDiffRequestSchema, s.reviewDiffSchema),
  comparison: endpoint("POST", `${session}/review-diff`, s.reviewDiffRequestSchema, s.reviewComparisonSchema),
  list: endpoint("POST", `${comments}/list`, s.reviewCommentListRequestSchema, s.reviewCommentSchema.array()),
  send: endpoint("POST", `${comments}/send`, s.reviewSetSendRequestSchema, s.reviewSetSchema, 201),
  create: endpoint("POST", comments, s.reviewCommentCreateSchema, s.reviewCommentSchema, 201),
  export: endpoint("POST", `${comments}/export`, s.reviewCommentExportRequestSchema, s.reviewCommentExportSchema, 201),
  status: endpoint("POST", `${comments}/status`, s.reviewCommentBatchStatusSchema, s.reviewCommentSchema.array()),
  reply: endpoint("POST", `${comments}/:comment/replies`, s.reviewMessageCreateSchema, s.reviewCommentSchema, 201),
  update: endpoint("PATCH", `${comments}/:comment`, s.reviewCommentUpdateSchema, s.reviewCommentSchema),
  delete: endpoint("DELETE", `${comments}/:comment`, noBody, noContent),
};

export const designAssetsHttp = endpoint("GET", "/app/design-assets", noBody,
  z.object({ path: z.string().regex(/^\/app\/design-assets\/[A-Za-z0-9_-]{43}\/$/) }).strict());

export const runtimeAppHttp = {
  open: endpoint("POST", `${session}/runtime-apps/open`, apps.runtimeAppOpenSchema, apps.runtimeAppViewSchema, 201),
  invoke: endpoint("POST", `${session}/runtime-apps/invoke`, apps.runtimeAppInvokeSchema, apps.runtimeToolResultSchema),
  close: endpoint("POST", `${session}/runtime-apps/close`, apps.runtimeAppCloseSchema, noContent),
};

export const fileHttp = {
  trust: endpoint("POST", "/app/trusted-directories", s.trustedDirectoryUpdateSchema, s.filesystemAccessSchema),
  untrust: endpoint("DELETE", "/app/trusted-directories", s.trustedDirectoryUpdateSchema, s.filesystemAccessSchema),
  chatTrust: endpoint("POST", `${session}/trusted-directories`, s.trustedDirectoryMutationSchema, s.chatMetadataSchema),
  browse: endpoint("POST", "/app/folders/browse", s.folderBrowseRequestSchema, s.folderBrowseResultSchema),
  list: endpoint("POST", `${files}/list`, s.canvasFileListRequestSchema, s.canvasFileListSchema),
  read: endpoint("POST", `${files}/read`, s.canvasFileReadRequestSchema, s.canvasFileContentSchema),
  resolve: endpoint("POST", `${files}/resolve`, s.canvasFileReadRequestSchema, s.canvasFileEntrySchema),
  rename: endpoint("POST", `${files}/rename`, s.canvasFileRenameRequestSchema, s.canvasFileEntrySchema),
  delete: endpoint("POST", `${files}/delete`, s.canvasFileDeleteRequestSchema, noContent),
  write: endpoint("POST", `${files}/write`, s.canvasFileWriteRequestSchema, s.canvasTextFileContentSchema),
  patch: endpoint("POST", `${files}/patch`, s.canvasFilePatchRequestSchema, s.canvasFileSavedSchema),
};

export const projectHttp = {
  create: endpoint("POST", "/app/projects", s.projectCreateSchema, s.projectSchema, 201),
  thread: endpoint("POST", `${project}/threads`, s.projectThreadCreateSchema, s.projectThreadSchema, 201),
  instructions: endpoint("GET", `${project}/files/instructions`, noBody, s.userInfoFileSchema),
  plan: endpoint("GET", `${project}/files/plan`, noBody, s.userInfoFileSchema),
  update: endpoint("PATCH", project, s.userInfoFileUpdateSchema, s.userInfoFileSchema),
  moveUp: endpoint("POST", `${project}/move-up`, noBody, s.projectSchema),
  rename: endpoint("PATCH", `${project}/name`, s.projectSchema.pick({ name: true }), s.projectSchema),
  snooze: endpoint("PATCH", `${project}/snooze`, s.projectSnoozeUpdateSchema, s.projectSchema),
  archive: endpoint("PATCH", `${project}/archive`, s.projectSchema.pick({ archived: true }), s.projectSchema),
};

// Subscription cards never expose the private cursor, grant, event history or pending payloads.
const pauseSubscription = z.strictObject({ id: z.uuid(), revision: z.int().positive() });
const subscriptionCard = pauseSubscription.extend({
  name: z.string().max(100), source: z.string().min(1).max(256), params: z.record(z.string(), z.json()),
  mode: z.enum(["test", "live"]), filtered: z.boolean(), pending: z.int().nonnegative(),
  expiresAt: z.int().nonnegative().nullable(), retryAt: z.int().nonnegative().nullable(),
  status: z.enum(["listening", "awaiting-baseline", "paused", "expired", "source-unavailable-or-changed",
    "locked", "not-configured", "approval-required", "missing-hosts", "unavailable", "invalid-path",
    "rate-limited", "forbidden", "invalid-response", "timeout", "cancelled", "poll-failed"]),
});
export type SubscriptionCardState = z.infer<typeof subscriptionCard>;
export type PauseSubscription = z.infer<typeof pauseSubscription>;

export const sessionHttp = {
  resetDisplay: endpoint("POST", "/app/chat-display-modes/reset", noBody, z.object({ cleared: z.number() })),
  rewind: endpoint("POST", `${session}/rewind`, s.conversationRewindSchema, s.conversationRewindResultSchema),
  replay: endpoint("POST", `${session}/replay`, s.conversationReplaySchema, ack),
  subscriptions: endpoint("GET", `${session}/subscriptions`, noBody, subscriptionCard.array().max(12)),
  pauseSubscription: endpoint("POST", `${session}/subscriptions/pause`, pauseSubscription, noContent),
  waits: endpoint("GET", `${session}/deferred-waits`, noBody, deferredWaitListResponseSchema),
  cancelWait: endpoint("POST", `${session}/deferred-waits/cancel`, deferredWaitCancelInputSchema, deferredWaitCancelResultSchema),
  viewed: endpoint("POST", `${session}/viewed`, noBody, noContent),
  unread: endpoint("POST", `${session}/unread`, noBody, noContent),
  temporary: endpoint("POST", `${session}/temporary`, noBody, noContent),
  details: endpoint("GET", `${session}/details`, noBody, s.chatDetailsSchema),
  compaction: endpoint("GET", `${session}/compactions/:marker`, noBody, s.compactionSummarySchema),
  submit: endpoint("POST", `${session}/messages`, s.sessionMessageSchema, ack),
  interrupt: endpoint("POST", `${session}/interrupt`, s.sessionInterruptSchema, ack),
  send: endpoint("POST", `${session}/queue/send`, sendQueuedMessagesSchema, ack),
  order: endpoint("PUT", `${session}/queue/order`, reorderPendingWorkSchema, ack),
  edit: endpoint("PATCH", `${session}/queue/:item`, editQueuedMessageSchema, ack),
  remove: endpoint("DELETE", `${session}/queue/:item`, noBody, ack),
  update: endpoint("PATCH", session, s.chatUpdateSchema, ack),
  delete: endpoint("DELETE", session, noBody, ack),
  removeResource: endpoint("POST", `${session}/resources/remove`, s.chatResourceRemovalSchema, ack),
};

export const commandHttp = {
  list: endpoint("GET", `${session}/commands`, noBody, s.appCommandSchema.array()),
  completions: endpoint("POST", `${session}/commands/completions`, s.appCommandCompletionRequestSchema, s.appCommandCompletionSchema.array().max(200)),
  autocomplete: endpoint("GET", `${session}/composer/autocomplete`, noBody, s.composerAutocompleteSchema),
  suggestions: endpoint("POST", `${session}/composer/suggestions`, s.composerSuggestionRequestSchema, s.composerSuggestionsSchema),
  complete: endpoint("POST", `${session}/composer/complete`, s.composerCompletionRequestSchema, s.composerCompletionSchema),
};

export const settingsHttp = {
  updateConfig: endpoint("PATCH", "/app/config", s.productConfigUpdateSchema, s.productConfigStateSchema),
  userInfo: endpoint("GET", "/app/user-info", noBody, s.userInfoFileSchema),
  updateUserInfo: endpoint("PATCH", "/app/user-info", s.userInfoFileUpdateSchema, s.userInfoFileSchema),
  updateSkill: endpoint("PATCH", "/app/skills/:skill", s.skillUpdateSchema, s.skillStateSchema),
  skillDocument: endpoint("GET", "/app/skills/:skill/document", noBody, s.skillDocumentSchema),
  saveSkill: endpoint("PUT", "/app/skills/:skill/document", s.skillDocumentUpdateSchema, s.skillDocumentSchema),
};

const policies = "/app/security/policies";
const chatSecurity = "/app/chats/:chat/security";
export const securityHttp = {
  policies: endpoint("GET", policies, noBody, security.securitySettingsStateSchema),
  save: endpoint("PUT", policies, security.toolPolicyStateSchema, security.toolPolicyStateSchema),
  test: endpoint("POST", "/app/security/test", security.toolPolicyTestSchema, security.toolPolicyDecisionSchema),
  classifiers: endpoint("GET", "/app/security/classifiers", noBody, z.object({ classifiers: z.array(z.string()) })),
  chat: endpoint("GET", chatSecurity, noBody, security.chatToolPolicyOverridesSchema),
  saveChat: endpoint("PUT", chatSecurity, security.chatToolPolicyOverridesSchema.omit({ chatId: true }), security.chatToolPolicyOverridesSchema),
};

const page = `${session}/plugin-pages`;
const permissions = "/app/plugins/page-permissions";
export const pageHttp = {
  permission: endpoint("GET", "/app/plugins/contributions/:plugin/:id/permissions", noBody, pages.pluginPagePermissionSchema),
  approvals: endpoint("GET", permissions, noBody, pages.pluginPageApprovalsSchema),
  revoke: endpoint("DELETE", `${permissions}/:fingerprint`, noBody, z.object({ revoked: z.literal(true) })),
  open: endpoint("POST", `${page}/:plugin/:id/open`, pages.pluginPageOpenSchema, pages.pluginPageOpenedSchema, 201),
  read: endpoint("POST", `${page}/read`, pages.pluginPageAccessSchema, pages.pluginPageFileSchema),
  save: endpoint("POST", `${page}/save`, pages.pluginPageSaveSchema, s.canvasTextFileContentSchema),
  tools: endpoint("POST", `${page}/tools`, pages.pluginPageToolCallsSchema, pages.pluginPageToolResultsSchema),
  close: endpoint("POST", `${page}/close`, pages.pluginPageAccessSchema, z.object({ closed: z.literal(true) })),
};

export const pluginHttp = {
  stylesheets: endpoint("GET", "/app/plugins/stylesheets", noBody, s.pluginStylesheetsSchema),
  stylesheet: endpoint("GET", "/app/plugins/stylesheets/:plugin", noBody, s.pluginStylesheetEntrySchema),
  contributions: endpoint("GET", "/app/plugins/contributions", noBody, s.pluginContributionsSchema),
  entry: endpoint("GET", "/app/plugins/contributions/:plugin/:id", noBody, s.pluginContributionEntrySchema),
  panel: endpoint("GET", `${session}/plugin-panels/:plugin/:id`, noBody, s.pluginPanelFileSchema),
  actions: endpoint("GET", "/app/plugins/composer-actions", noBody, s.composerActionsSchema),
  voices: endpoint("GET", "/app/plugins/speech-outputs", noBody, s.speechOutputsSchema),
};

export const automationHttp = {
  create: endpoint("POST", "/app/automations", s.automationCreateSchema, s.automationSchema, 201),
  update: endpoint("PATCH", "/app/automations/:id", s.automationUpdateSchema, s.automationSchema),
  delete: endpoint("DELETE", "/app/automations/:id", noBody, noContent),
  run: endpoint("POST", "/app/automations/:id/run", s.automationRunRequestSchema, s.automationRunSchema, 202),
};
