import type { Extension, ToolExecutionApi, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";

export type NativeContext = Parameters<ToolRegistration["execute"]>[2];
export type NativeJson = Exclude<ToolExecutionResult["structuredOutput"], undefined>;
export type NativeSettings = Readonly<Record<string, string | number | boolean>>;
export interface NativePluginSource {
  readonly plugin: string;
  readonly root: string;
  readonly digest: string;
  readonly identity: string;
  /** Monotonic process incarnation; revisions additionally fence process restart. */
  readonly epoch: number;
  readonly revision: string;
}
/** Trusted Node code, NOT a sandbox. Services never return credential values. */
export interface NativePluginHost {
  readonly source: NativePluginSource;
  readonly info: { readonly host: "promi"; readonly nativeContract: 1; readonly sectionPrefix: string };
  /** Immutable settings for this source incarnation. A later turn can use a fresh binding. */
  settings(): NativeSettings;
  onDispose(cleanup: () => void | Promise<void>): void;
  /** Requires an active, source-owned actual native tool invocation. */
  call(api: ToolExecutionApi, operation: string, request: NativeJson, context: NativeContext): Promise<NativeJson>;
  /** `fetch` with the plugin's chosen `apiKey` attached by Promi. Use `credentialFetch` from the SDK. */
  credentialFetch?(api: ToolExecutionApi, input: string | URL | Request, init: NativeCredentialFetchInit | undefined, context: NativeContext): Promise<Response>;
}
/** A normal `RequestInit`. Where the key goes is fixed by the manifest's `credentialAuth`. */
export type NativeCredentialFetchInit = RequestInit;
/** Return the ACTUAL public Durable Extension, named `plugin.<manifest name>`. */
export type NativePluginFactory = (host: NativePluginHost) => Extension | Promise<Extension>;
export interface NativePluginInvocation {
  readonly source: NativePluginSource;
  readonly taskId: ToolExecutionApi["taskId"];
  readonly conversationId: ToolExecutionApi["conversationId"];
  readonly callId: string;
  /** Services must check immediately before irreversible commit/publication, not just on entry. */
  assertCurrent(): void;
}
export type NativePluginService = (invocation: NativePluginInvocation, request: NativeJson, context: NativeContext) => Promise<NativeJson>;
