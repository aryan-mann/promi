import type { PermissionPolicy, PromiRuntime } from "@promi/runtime";
import { resolveUntilOwner } from "@promi/runtime/native";
import type { NativeUntilTaskAuthority } from "../scheduling/until-task-authority.js";
import { decideWithStore } from "./security.js";
import type { SecurityJudge } from "./judge.js";
import { describeDenial, evaluatePolicies, type ToolPolicyStore } from "./tool-policies.js";
import { toolPolicyAliases } from "./tool-policy-aliases.js";
import type { NativeSubagents } from "../system/subagents/subagents.js";
import type { NativeHostOperations } from "../system/product-tools/host-operations.js";
import type { NativePermissionJudgeOwner } from "./permission-judge-owner.js";

/** Existing root/host/until policy remains authoritative. Child catalogue scope
 * now comes from the concrete issuer's exact frozen registration allowlist,
 * rather than a second four-name list that would silently deny delegated tools. */
export function durableSecurity(options: {
  runtime(): PromiRuntime; store: ToolPolicyStore; interactive(chatId: string): boolean; cwd(chatId: string): string;
  children?(): NativeSubagents; hosts?(): NativeHostOperations; until?: NativeUntilTaskAuthority;
  userMessages(chatId: string): Promise<readonly string[]>;
  attendance(input: { taskId: Parameters<PermissionPolicy>[4]; conversationId: Parameters<PermissionPolicy>[1]; call: Parameters<PermissionPolicy>[0]; models: Parameters<PermissionPolicy>[5] }, context: Parameters<PermissionPolicy>[2]): Promise<"interactive" | "unattended" | "invalid">;
  judges?: NativePermissionJudgeOwner;
  judge?(models: Parameters<PermissionPolicy>[5], chatId: string): SecurityJudge;
}): PermissionPolicy {
  return async (call, conversationId, context, phase, taskId, models, invocation) => {
    const conversation = await options.runtime().engine.commit(tx => tx.conversation(conversationId), context);
    if (!conversation) return { kind: "deny", revision: "unknown-native-owner" };
    let app: Awaited<ReturnType<NativeHostOperations["provePolicy"]>>;
    if (options.hosts) {
      try {
        const host = await options.hosts().provePolicy(call, conversationId, context, taskId, models);
        if (host?.appRoot) app = host;
        else if (host) {
          const id = host.publicId, revision = `${options.store.revision()}:${options.store.chatOverrides(id).revision}:native-host-action-v1:${options.store.authorityRevision(id)}`;
          const quick = evaluatePolicies(options.store.effectivePolicies(id), call.name, call.arguments, toolPolicyAliases(call.name)); host.guard.assertCurrent();
          if (quick.denies[0]) return { kind: "deny", revision, reason: describeDenial(quick.denies[0]) };
          if (quick.asks.length || quick.judge.length) return { kind: "deny", revision }; return { kind: "allow", revision };
        }
      } catch { return { kind: "deny", revision: "revoked-native-host-action" }; }
    }
    if (conversation.owner && !app) {
      if (!options.children) return { kind: "deny", revision: "child-subset" };
      try {
        const child = await options.children().proveChild(taskId, conversationId, models);
        if (!child.tools.includes(call.name)) return { kind: "deny", revision: "child-subset" };
        const revision = `${options.store.revision()}:${options.store.chatOverrides(child.parentPublicId).revision}:native-child-v1:${options.store.authorityRevision(child.parentPublicId)}`;
        const quick = evaluatePolicies(options.store.effectivePolicies(child.parentPublicId), call.name, call.arguments, toolPolicyAliases(call.name)); child.guard.assertCurrent();
        if (quick.denies[0]) return { kind: "deny", revision, reason: describeDenial(quick.denies[0]) };
        if (quick.asks.length || quick.judge.length) return { kind: "deny", revision }; return { kind: "allow", revision };
      } catch { return { kind: "deny", revision: "revoked-native-child" }; }
    }
    const scheduled = await resolveUntilOwner(options.runtime().engine, taskId, context);
    if (scheduled.kind === "invalid") return { kind: "deny", revision: "unknown-native-owner" };
    if (scheduled.kind === "until") {
      if (!options.until || scheduled.cancelled) return { kind: "deny", revision: "until-unavailable" };
      try {
        const proof = await options.until.provePolicy({ taskId, conversationId, models }, call.name, context), id = proof.publicId;
        const revision = `${options.store.revision()}:${options.store.chatOverrides(id).revision}:native-until-v1:${options.store.authorityRevision(id)}`;
        const quick = evaluatePolicies(options.store.effectivePolicies(id), call.name, call.arguments, toolPolicyAliases(call.name)); proof.guard.assertCurrent();
        if (quick.denies[0]) return { kind: "deny", revision, reason: describeDenial(quick.denies[0]) };
        if (quick.asks.length || quick.judge.length) return { kind: "deny", revision }; return { kind: "allow", revision };
      } catch { return { kind: "deny", revision: "revoked-native-until" }; }
    }
    app?.guard.assertCurrent();
    const attendance = app ? app.interactive ? "interactive" : "unattended" : await options.attendance({ taskId, conversationId, call, models }, context);
    if (attendance === "invalid") return { kind: "deny", revision: "unknown-native-owner" };
    const unattended = attendance === "unattended", identity = app ? { publicId: app.publicId, child: false } : await options.runtime().publicIdentity(conversationId);
    if (!identity || identity.child) return { kind: "deny", revision: "unknown-principal" };
    const id = identity.publicId, revision = `${options.store.revision()}:${options.store.chatOverrides(id).revision}:${identity.child ? "child" : "root"}:${options.store.authorityRevision(id)}`;
    const aliases = toolPolicyAliases(call.name), args = call.arguments;
    const startsModel = [call.name, ...aliases].some(name => ["classify", "automations_trigger", "automations_write", "notify"].includes(name)
      || (name === "subagents" && args.kind === "start")
      || (name === "automations" && ["create", "update", "delete", "run"].includes(String(args.kind)))
      || (name === "wait" && (args.kind === "deferred" || args.kind === "until"))
      || (name === "schedule" && ["after", "at", "until"].includes(String(args.kind)))
      || (name === "threads_write" && (args.kind === "send" || (args.kind === "create" && Array.isArray(args.chats) && args.chats.some(chat => typeof chat === "object" && chat !== null && !Array.isArray(chat) && chat.autostart === true)))));
    if (unattended && startsModel) return { kind: "deny", revision };
    const quick = evaluatePolicies(options.store.effectivePolicies(id), call.name, args, aliases);
    if (quick.denies[0]) return { kind: "deny", revision, reason: describeDenial(quick.denies[0]) };
    if (unattended && (quick.asks.length || quick.judge.length)) return { kind: "deny", revision };
    let judge: SecurityJudge | undefined;
    let attempt: Awaited<ReturnType<NativePermissionJudgeOwner["admit"]>>["attempt"];
    if (options.judges && !unattended) {
      try { ({ judge, attempt } = await options.judges.admit(call, conversationId, taskId, models, id, context, phase, invocation,
        app?.appRoot && { root: app.appRoot, guard: app.guard })); }
      catch { return { kind: "deny", revision: "revoked-native-judge-source", reason: "Current source authority or an exact raw model-authored recovery preview is unavailable. Recovery refused; the original action is retained." }; }
    }
    if (phase !== "initial") return quick.asks.length || attempt?.recovered ? { kind: "ask", revision, summary: `Allow ${call.name}?`, ttlMs: 300000, ...(attempt ? { attempt } : {}) } : { kind: "allow", revision, ...(attempt ? { attempt } : {}) };
    // Only a judge reads the conversation; reading the trajectory on every tool call is costly.
    const userMessages = judge && quick.judge.length ? await options.userMessages(id) : [];
    const decision = await decideWithStore(options.store, { tool: call.name, args, aliases, chatId: id, cwd: options.cwd(id), userMessages }, judge, context.abortSignal);
    app?.guard.assertCurrent();
    if (decision.verdict === "deny") return { kind: "deny", revision, reason: decision.reason };
    if (decision.verdict === "allow" && !attempt?.recovered) return { kind: "allow", revision, ...(attempt ? { attempt } : {}) };
    if (identity.child || !options.interactive(id)) return { kind: "deny", revision };
    return { kind: "ask", revision, summary: `Allow ${call.name}? ${decision.reason ?? "Fresh confirmation required after interruption"}`.slice(0, 500), ttlMs: 300000, ...(attempt ? { attempt } : {}) };
  };
}
