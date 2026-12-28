import type { Extension, ToolRegistration } from "@promi/runtime/plugins";
import type { DiscoveredAgentPlugin } from "../manifest.js";
import type { PluginSetupStateStore } from "../setup-state.js";
import type { ProductConfigStore } from "../../../config/store.js";
import type { NativePrivateAuthority } from "../../../vault/private-authority.js";
import type { PluginPublicationOptions } from "../../product-tools/platform-publication.js";
import type { NativePublicationQuiescence } from "../../product-tools/publication-quiescence-proof.js";
import type { NativeDeclaration } from "../source.js";
import type { NativeContext, NativeCredentialFetchInit, NativePluginFactory, NativePluginHost, NativePluginInvocation, NativePluginService, NativePluginSource, NativeSettings } from "../contract.js";

export type Config = Pick<ProductConfigStore, "snapshot" | "subscribe" | "setPluginOverride" | "setPluginConfiguration">;
export interface Candidate { plugin: DiscoveredAgentPlugin; declaration?: NativeDeclaration; piPackage?: string; problem?: string; bundled: boolean; retainedRoot?: string }
export interface Loaded {
  source: NativePluginSource; extension: Extension; hostTools: ReadonlySet<string>;
  settings: NativeSettings;
  setupRevision?: number;
  configRevision: number;
  /** This plugin's own saved preference and settings at configRevision. */
  configSlice: string;
  sourceIncarnation: string;
  /** Same package root throughout this source's lifetime, including post-consent checks. */
  piPackage?: string;
  lease: AbortController;
  installed: boolean;
  host?: NativePluginHost;
  /** A fresh settings binding can use only this already-imported factory and
   * exactly the same installed entry points. Never replace the registry here. */
  factory?: NativePluginFactory;
  handlers?: Extension;
  hasPluginCleanup?: boolean;
  dormant?: boolean;
  registration?: { readonly signal: AbortSignal; assertCurrent(): void };
  cleanups: Array<() => void | Promise<void>>;
}
export interface NativePluginManagerOptions {
  /** Skill folders the host copied from enabled plugins at runtime (registerNativePluginSkills). */
  extraSkillPaths?: () => readonly string[];
  /** Compiled host-only mode: no discovery, activation, publication or mutation. */
  readonly mode?: "disabled";
  readonly registry: Pick<ReturnType<typeof import("@promi/runtime/plugins").createRegistry>, "snapshot" | "install" | "uninstall"> & {
    /** Genuine PromiRuntime registry lease; mandatory for private publication ownership. */
    capture?(extension: Extension): { readonly signal: AbortSignal; assertCurrent(): void };
  };
  /** Distribution-owned catalogue only. Never populate this from third-party manifests. */
  readonly builtIns?: readonly { readonly root: string; readonly source?: "Core" | "Optional"; readonly preserveManagedLocal?: boolean }[];
  /**
   * REQUIRED product admission barrier. Block new work, drain ALL tasks/approvals (including
   * background children), execute publication, rebind every affected conversation before release.
   * A mere waitForIdle() followed by an unlocked callback is NOT sufficient.
   */
  readonly withIdleRebind: (publish: (proof?: NativePublicationQuiescence) => Promise<void>, options?: PluginPublicationOptions) => Promise<void>;
  /** Production only. Ordinary admission excludes maintenance, not other conversations. */
  readonly withSettingsAdmission?: <T>(work: () => Promise<T>) => Promise<T>;
  readonly publicationRuntime?: import("@promi/runtime").PromiRuntime;
  /** Exact content/source consent. No callback means default deny, even defaultEnabled plugins. */
  readonly consent?: (source: NativePluginSource, stage: (commit: () => void) => void) => boolean | Promise<boolean>;
  readonly services?: Readonly<Record<string, NativePluginService>>;
  /** Core-owned keyed fetch behind `host.credentialFetch`. */
  readonly credentialFetch?: (invocation: NativePluginInvocation, input: string | URL | Request, init: NativeCredentialFetchInit | undefined, context: NativeContext) => Promise<Response>;
  /** Parent's native permission wrapper; applied to every tool after source fencing. */
  readonly secure: (tool: ToolRegistration) => ToolRegistration;
  readonly onDiagnostic?: (message: string) => void;
  /** Protected native task definitions owned by the product host ingress, never pi.tool/generation. */
  readonly hostTaskKinds?: readonly `promi.${string}`[];
  /** Default false. Set only after a genuine native host-action ingress has been adopted. */
  readonly hostActionIngressReady?: boolean;
  /** Reserve product tools even when their implementations are not installed in this registry yet. */
  readonly protectedToolNames?: readonly string[];
  /** Actual profile-owned recovery store, loaded/recovered BEFORE native work is resumed.
   * Mandatory if a native setup publisher is installed. Missing does not enable that tool. */
  readonly setupState?: Pick<PluginSetupStateStore, "getForAuthority" | "revision">;
  /** The SAME profile/Harness composite used by beginModelOperation and private services.
   * Omission supports standalone registry boundary tests only; it is NOT private publication
   * protection. Never create another owner or replace the task's Models here. */
  readonly privateAuthority?: NativePrivateAuthority;
}
