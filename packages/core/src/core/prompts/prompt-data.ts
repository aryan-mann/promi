/** SDK-free product metadata. These values confer no tool, filesystem, or task authority. */
export type OperatingEnvironment = "cli" | "web" | "electron";
export interface PromptSkill {
  name: string;
  description: string;
  filePath: string;
  disabled?: boolean;
  disableModelInvocation?: boolean;
}
export interface ProjectPromptContext {
  projectId: string;
  projectName: string;
  directory: string;
  coordinatorChatId: string;
  role: "coordinator" | "thread";
  threadName?: string;
  threadDirectory?: string;
}
export interface ParentChatPromptContext {
  chatId: string;
  parentChatId: string;
  relation: "subthread" | "fork";
}
export interface PromptRoot { path: string; access: "read" | "read-write" }
export interface PromptResource {
  /** Stable source identity; never a plugin callback. */
  source: string;
  enabled: boolean;
  /** Host-filtered authorization, including child/source restrictions. */
  allowed: boolean;
  skills?: readonly PromptSkill[];
  /** Passive instructions from an approved resource, not dynamically executed code. */
  guidance?: string;
}
export type PromptPrincipal =
  | { kind: "chat"; chatId: string; main: boolean; temporary: boolean; automation: boolean;
      project?: ProjectPromptContext; parent?: ParentChatPromptContext }
  | { kind: "child"; childId: string; parentChatId: string; role: "scout" | "worker" | "other";
      assignment: string; roots: readonly PromptRoot[] };
export interface NativePromptSnapshot {
  /** Resolve from the actual native conversation/task ownership, NEVER just mapped parent ID. */
  principal: PromptPrincipal;
  environment: OperatingEnvironment;
  /** Complete confirmed user text; absent for a child unless explicitly authorized for it. */
  userInformation?: string;
  /** Requires explicit child launch/access authorization; parent mapping is never sufficient. */
  allowChildUserInformation?: boolean;
  skills: readonly PromptSkill[];
  resources: readonly PromptResource[];
  /** Trusted product paths from AppPaths, not user/model-selected arbitrary host paths. */
  reviewDatabaseFile?: string;
  sandbox: "protected" | "unprotected";
  roots: readonly PromptRoot[];
  /** Approved, enabled components described by the SDK-free protocol registry helper. */
  messageUiGuide?: string;
  /** Host-only authentication entry label, e.g. Settings → Models; status-only, never a value. */
  authenticationEntry?: string;
}
