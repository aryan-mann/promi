import { createHostTools, type NativeToolHost, type PromiRuntime } from "@promi/runtime";
import { context as nativeContext, resolveUntilOwner } from "@promi/runtime/native";
import type { createNativePlatformUntil } from "../scheduling/until-platform.js";
import type { NativeSubagents } from "../system/subagents/subagents.js";
import { NodeExecutionEnv } from "@promi/runtime/node";
import { scopedChildFilesystem } from "../system/subagents/child-filesystem-env.js";
import type { NativeHostOperations } from "../system/product-tools/host-operations.js";
import { closedHostActionEnvironment } from "../system/product-tools/host-action-env.js";
import type { AppPaths } from "@promi/config";
import type { BashSupervisor } from "../bash/supervisor.js";
import type { ProductConfigStore } from "../config/store.js";
import { isProductDocumentationReference, PLUGIN_DOCUMENTATION_PREFIX, readPluginDocumentation, resolveProductDocumentationPath, type PluginDocumentationLookup } from "../prompts/product-docs.js";
import { isResourceUrl } from "../chats/resource-urls.js";
import { createSandboxedBashOperations } from "../bash/sandbox.js";
import type { TrustedDirectoryPolicy } from "./trusted-directories.js";

/** Bind native tools to the existing live trust policy and protected worker/credential route implementation. */
export function durableFilesystem(options: {
  runtime(): PromiRuntime;
  paths: AppPaths;
  policy(id: string): TrustedDirectoryPolicy;
  cwd(id: string): string;
  config: ProductConfigStore;
  supervisor: BashSupervisor;
  /** Subagent grants, delayed only for pre-open construction. */
  children?(): NativeSubagents;
  hosts?(): NativeHostOperations;
  until?(): ReturnType<typeof createNativePlatformUntil> | undefined;
  productDocumentationRoot?: string;
  developmentDocumentationRoot?: string;
  pluginDocumentation?: PluginDocumentationLookup;
  /** skill:// and prompt:// addresses for a chat; see resource-urls.ts. */
  resource?(chatId: string, url: string): string;
}) {
  const host: NativeToolHost = {
    async resolve(request, invocation, context) {
      context.abortSignal?.throwIfAborted();
      const runtime = options.runtime();
      const attendance = await resolveUntilOwner(runtime.engine, invocation.taskId, context);
      if (attendance.kind === "invalid") throw new Error("Unknown scheduled filesystem caller");
      if (attendance.kind === "until") {
        const owner = options.until?.(); if (!owner) throw new Error("Scheduled filesystem owner unavailable");
        const retained = await owner.authorizeFilesystem(request, invocation, context);
        retained.assertCurrent(); return retained.path;
      }
      const conversation = await runtime.engine.commit(tx => tx.conversation(invocation.conversationId), context);
      if (!conversation) throw new Error("Unknown filesystem principal");
      if (conversation.owner) {
        if (!options.children) throw new Error("Child filesystem capability unavailable");
        const documentation = isProductDocumentationReference(request.path);
        if (documentation && request.operation !== "read") throw new Error("Product documentation is read-only");
        const input = documentation
          ? resolveProductDocumentationPath(request.path, options.productDocumentationRoot, options.developmentDocumentationRoot) : request.path;
        return options.children().resolveFile(invocation, { ...request, path: input });
      }
      const identity = await runtime.publicIdentity(invocation.conversationId);
      if (!identity || identity.child) throw new Error("Unknown filesystem principal");
      if (isProductDocumentationReference(request.path)) {
        if (request.operation !== "read") throw new Error("Product documentation is read-only");
        if (request.path.startsWith(PLUGIN_DOCUMENTATION_PREFIX)) return { text: readPluginDocumentation(request.path, options.pluginDocumentation) };
        return resolveProductDocumentationPath(request.path, options.productDocumentationRoot, options.developmentDocumentationRoot);
      }
      if (isResourceUrl(request.path)) {
        if (request.operation !== "read") throw new Error("Skills and prompt templates are read-only");
        if (!options.resource) throw new Error("Skills are unavailable");
        return options.resource(identity.publicId, request.path);
      }
      const policy = options.policy(identity.publicId);
      const writable = request.operation === "write" || request.operation === "edit";
      const path = request.operation === "write" ? policy.resolveWritablePath(request.path) : policy.resolveTrustedPath(request.path, writable ? "write" : "read");
      // One-call out-of-root exceptions must be ported to durable consent before enabling them here.
      // A requestApproval argument never grants access by itself.
      context.abortSignal?.throwIfAborted();
      return path;
    },
    async bash(invocation, command, execution) {
      const runtime = options.runtime();
      const conversation = await runtime.engine.commit(tx => tx.conversation(invocation.conversationId), nativeContext.BACKGROUND_CONTEXT);
      if (!conversation || conversation.owner) throw new Error("This conversation has no process capability");
      const identity = await runtime.publicIdentity(invocation.conversationId);
      if (!identity || identity.child) throw new Error("This conversation has no process capability");
      return createSandboxedBashOperations(
        options.cwd(identity.publicId), options.policy(identity.publicId), options.config, options.supervisor, identity.publicId,
      ).exec(command, options.cwd(identity.publicId), execution);
    },
  };
  return {
    // One set of file tools. A subagent's calls resolve against its grant (host.resolve above),
    // so children use these same registrations; bash refuses every child.
    extension: createHostTools(host),
    // Node's shell is not registered as a model capability. bash above always uses the protected worker.
    env: async ({ cwd, conversationId }: { cwd?: string; conversationId: import("@promi/runtime/native").ConversationId }) => {
      const conversation = await options.runtime().engine.commit(tx => tx.conversation(conversationId), nativeContext.BACKGROUND_CONTEXT);
      if (!conversation) throw new Error("Unknown filesystem principal");
      const env = new NodeExecutionEnv({ cwd: cwd ?? options.paths.workspaceDir, shellEnv: {} });
      if (!conversation.owner) return env;
      // The exact private original host invocation may receive an environment object,
      // never the ambient Node backend. Unknown/expired owned scopes still fail closed.
      const host = await options.hosts?.().environmentScope(conversationId);
      if (host) return closedHostActionEnvironment(env, host);
      if (!options.children) throw new Error("Child filesystem capability unavailable");
      return scopedChildFilesystem(env, await options.children().filesystemScope(conversationId));
    },
  };
}
