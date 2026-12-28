/** Product domain boundary. No agent SDK, runtime handles, credentials, or session facade. */
export type ProductJson = null | boolean | number | string | ProductJson[] | { [key: string]: ProductJson };
export type ProductObject = { [key: string]: ProductJson };
export interface ProductSource {
  /** Canonical source identity and content/schema revision, not just a display/plugin name. */
  id: string;
  fingerprint: string;
  pluginId?: string;
  path?: string;
}
export interface ProductPrincipal {
  conversationId: number;
  chatId: string;
  taskId: number;
  rootTaskId: number;
  role: "main" | "chat" | "coordinator" | "project-worker" | "subagent";
  temporary: boolean;
  automation: boolean;
  unattended: boolean;
  interactive: boolean;
  projectId?: string;
  source: ProductSource;
}
export interface ProductCall {
  principal: ProductPrincipal;
  callId: string;
  signal: AbortSignal;
  /** Synchronous final publication guard; use at native beforeCommit / domain writer admission. */
  assertCurrent(): void;
  /** Reread native ownership, source revision, and cheap execution policy; never judge or prompt. */
  revalidate(): Promise<void>;
}
export interface ProductConfirmation {
  title: string;
  message: string;
  details?: { label: string; content: string; format: "json" | "text" };
  confirmLabel?: string;
}
/** Prepared values capture exact revision/source/arguments; commit must compare them atomically. */
export interface ProductChange {
  confirmation: ProductConfirmation;
  commit(call: ProductCall): Promise<ProductJson>;
}
export interface CreationInput {
  title: string; initial_user_message: string; autostart: boolean; visibility?: import("@promi/protocol").ChatVisibility;
  projectId?: string; parentChatId?: string; model?: string;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
}
/** Tools can run a bound plan once, not obtain a receipt or invoke a bare domain commit. */
export interface ProductPlan {
  execute(call: ProductCall, declined: ProductJson): Promise<ProductJson>;
}
export type NotifyInput = import("./contract.js").NotificationRequest;
export interface NotificationDelivery {
  chatId: string; status: "inserted" | "queued" | "deduplicated"; notificationId?: string;
}
export interface Question {
  id: string; kind: "single" | "multi" | "text"; question: string;
  header?: string; description?: string; placeholder?: string; options?: string[];
}
export interface Link { title: string; description: string; uri: string }
export type PresentationInput = { kind: "file"; config: { path: string } } | { kind: "local_review"; config: { repoPath: string } };
export type ConfigRead = {} | { action: "search"; query?: string } | { action: "describe"; config: string } | { action: "read"; config: string; operation: string; input?: unknown };
export interface ConfigMutation { config: string; operation: string; expectedRevision?: number; input: unknown }
export interface ProductDomains {
  subscriptions?(call: ProductCall, input: import("../../subscriptions/parameters.js").Request): Promise<ProductJson>;
  ui: {
    inspect(call: ProductCall, input: import("@promi/protocol").PromiUiInput): Promise<ProductObject>;
    questions(call: ProductCall, questions: Question[], title?: string): Promise<{ status: "cancelled" } | { status: "answered"; value: unknown }>;
  };
  vault: {
    authorizePlugin(call: ProductCall, input: { key: string; field: string; revision?: number }): Promise<ProductJson>;
    /** Host-managed VaultRequests flow. Private submission stays on the private HTTP owner. */
    request(call: ProductCall, input: { key: string; operation: "save" | "replace"; purpose?: string }): Promise<{ status: "cancelled" } | { status: "saved"; reference: string }>;
  };
  threads: {
    read(call: ProductCall, request: ProductObject): Promise<ProductJson>;
    workers(call: ProductCall, operation: "workers" | "archive_workers" | "restore_workers", ids?: readonly string[], offset?: number): Promise<ProductJson>;
    /** Pure preparation: trim titles and validate model+effort before asking. No mutation/inference. */
    prepareCreate(call: ProductCall, chats: CreationInput[]): Promise<ProductPlan>;
    update(call: ProductCall, chats: ProductObject[]): Promise<ProductJson>;
    /** One thread's organization metadata, and its links. */
    describe(call: ProductCall, chatId: string): Promise<ProductJson>;
  };
  notifications: {
    /** Enforce real human authorization/report acceptance, inferred destination/provenance and wake-depth. */
    deliver(call: ProductCall, request: NotifyInput): Promise<NotificationDelivery>;
  };
  links: { read(call: ProductCall): Promise<Link[]>; set(call: ProductCall, links: Link[]): Promise<Link[]> };
  present(call: ProductCall, input: PresentationInput): Promise<{ id: string; kind: string }>;
  plugins: {
    /** Free reads: local plugins and their live, previous and waiting copies. */
    inspect(call: ProductCall): Promise<ProductJson>;
    diagnostics(call: ProductCall, filters: { plugin?: string; attempt?: string }): Promise<ProductJson>;
    /** Write a working native plugin into a new folder this chat may write. Loads nothing. */
    scaffold(call: ProductCall, input: { name: string; directory?: string; displayName?: string; description?: string }): Promise<ProductJson>;
    /** Copy a folder this chat may read into the plugin's waiting copy and check it. Loads nothing. */
    prepare(call: ProductCall, source: string): Promise<ProductJson>;
    /** Freeze the exact code (or removal) before the user approves; applies once work settles. */
    prepareChange(call: ProductCall, input: { action: "activate" | "rollback" | "restore" | "remove"; plugin: string }): Promise<ProductPlan>;
  };
  config: {
    read(call: ProductCall, input: ConfigRead): Promise<ProductJson>;
    prepare(call: ProductCall, input: ConfigMutation): Promise<ProductPlan>;
  };
  automations: {
    read(call: ProductCall, input: ProductObject): Promise<ProductJson>;
    /** Validate cron/timezone/model/effort/inputSchema, freeze exact changes and revision before consent. */
    prepareWrite(call: ProductCall, input: ProductObject): Promise<ProductPlan>;
    /** Freeze definition revision and validated arguments; commit admits run at that revision. */
    prepareTrigger(call: ProductCall, input: { id: string; arguments?: Record<string, unknown> }): Promise<ProductPlan>;
  };
}
