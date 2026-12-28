import type { NativePluginManager } from "./manager.js";
import type { NativePluginService } from "./contract.js";
import type { NativePluginCallers } from "./callers.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";

const text = (value: unknown, max: number, field: string, optional = false): string | undefined => {
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`promi.confirm ${field} must be 1 to ${max} characters`);
  return value;
};

/** Service closures authenticate original invocation/source before yielding profile-owned
 * metadata. A plugin cannot ask for another plugin, a selected chat ID or an arbitrary path.
 * No raw credential resolver, Models replacement, loader or legacy session enters this map. */
export function nativePluginServices(options: { plugins(): NativePluginManager; artifactsDir: string; callers: NativePluginCallers; interactions?: InteractionBroker; captureActionChat?(chatId: string): () => void; reportAction?(chatId: string, id: string, title: string, message: string): Promise<void> }): Readonly<Record<string, NativePluginService>> {
  const metadata: NativePluginService = async (invocation, request, context) => {
    invocation.assertCurrent();
    if (request !== null) throw new Error("Plugin metadata accepts no caller parameters");
    const source = options.plugins().activeSource(invocation.source.plugin);
    if (!source || source !== invocation.source) throw new Error("Original plugin source unavailable");
    const caller = await options.callers.resolve(invocation, context);
    caller.assertCurrent(); invocation.assertCurrent();
    return { plugin: source.plugin, root: source.root, digest: source.digest, revision: source.revision,
      chatId: caller.chatId, fromPage: caller.fromPage,
      artifactsDir: caller.interactive && caller.chatId && !caller.fromPage ? options.artifactsDir : null };
  };
  const caller = async (invocation: Parameters<NativePluginService>[0], context: Parameters<NativePluginService>[2]) => {
    invocation.assertCurrent();
    const source = options.plugins().activeSource(invocation.source.plugin);
    if (!source || source !== invocation.source) throw new Error("Original plugin source unavailable");
    const resolved = await options.callers.resolve(invocation, context);
    resolved.assertCurrent(); invocation.assertCurrent();
    return resolved;
  };
  // Whether the calling chat can answer a prompt now, without asking anything.
  const interactive: NativePluginService = async (invocation, request, context) => {
    if (request !== null) throw new Error("promi.interactive accepts no parameters");
    const resolved = await caller(invocation, context);
    return { interactive: !!(resolved.chatId && resolved.interactive && options.interactions) };
  };
  // Ask the person in the calling chat to approve something a plugin tool is about to do.
  const confirm: NativePluginService = async (invocation, request, context) => {
    if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("promi.confirm needs { title, message? }");
    const { title, message, confirmLabel, details, timeoutSeconds, ...rest } = request as Record<string, unknown>;
    if (Object.keys(rest).length) throw new Error("promi.confirm accepts title, message, confirmLabel, details and timeoutSeconds");
    if (timeoutSeconds !== undefined && (typeof timeoutSeconds !== "number" || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600)) throw new Error("promi.confirm timeoutSeconds must be a whole number from 1 to 3600");
    const ask = { title: text(title, 200, "title")!, message: text(message, 20_000, "message", true), confirmLabel: text(confirmLabel, 60, "confirmLabel", true) };
    let shown: { label: string; content: string; format?: "text" | "json" } | undefined;
    if (details !== undefined) {
      const d = details as Record<string, unknown>;
      if (!d || typeof d !== "object" || (d.format !== undefined && d.format !== "text" && d.format !== "json")) throw new Error("promi.confirm details must be { label, content, format? }");
      shown = { label: text(d.label, 200, "details.label")!, content: text(d.content, 100_000, "details.content")!, ...(d.format ? { format: d.format as "text" | "json" } : {}) };
    }
    const resolved = await caller(invocation, context);
    if (!resolved.chatId || !resolved.interactive || !options.interactions) return { confirmed: false, interactive: false };
    const signals = [context.abortSignal, timeoutSeconds ? AbortSignal.timeout(timeoutSeconds * 1000) : undefined].filter((s): s is AbortSignal => !!s);
    const signal = signals.length ? AbortSignal.any(signals) : new AbortController().signal;
    let reply: Awaited<ReturnType<InteractionBroker["request"]>>;
    // An unanswered prompt that times out closes and counts as a "no"; a cancelled tool call still throws.
    try { reply = await options.interactions.request({ kind: "confirm", sessionId: resolved.chatId,
      title: `${invocation.source.plugin}: ${ask.title}`, ...(ask.message ? { message: ask.message } : {}),
      ...(ask.confirmLabel ? { confirmLabel: ask.confirmLabel } : {}), ...(shown ? { details: shown } : {}) }, signal); }
    catch (error) { if (context.abortSignal?.aborted || !signal.aborted) throw error; reply = { status: "cancelled" }; }
    resolved.assertCurrent(); invocation.assertCurrent();
    return { confirmed: reply.status === "submitted" && reply.kind === "confirm" && reply.confirmed, interactive: true };
  };
  const offerAction: NativePluginService = async (invocation, request, context) => {
    const resolved = await caller(invocation, context);
    const interactions = options.interactions;
    if (!resolved.chatId || !resolved.interactive || resolved.fromPage || !interactions || !options.captureActionChat) throw new Error("Action cards require an interactive chat");
    if (!request || typeof request !== "object" || Array.isArray(request) || Object.keys(request).length !== 2
      || typeof request.name !== "string" || !Object.hasOwn(request, "input") || request.input === undefined) throw new Error("Action offer needs { name, input }");
    const json = JSON.stringify(request.input);
    if (Buffer.byteLength(json) > 8192) throw new Error("Action proposal is too large");
    const manager = options.plugins();
    const action = manager.actionCard(invocation.source, request.name);
    if (!action) throw new Error("No action with that name is registered by this plugin");
    const chatId = resolved.chatId, assertChat = options.captureActionChat(chatId);
    const details = action.describe(JSON.parse(json)); // Separate copy: describing cannot mutate the exact admitted input.
    if (typeof details !== "string" || !details.trim() || details.length > 750) throw new Error("Provide a bounded description of the proposed action");
    resolved.assertCurrent(); invocation.assertCurrent();
    const proof = manager.captureSource(invocation.source);
    const assertCurrent = () => { proof.assertCurrent(); assertChat(); };
    try {
      const title = `${invocation.source.plugin}: ${action.title}`;
      const card = interactions.actions.offer({ sessionId: chatId, title, buttonLabel: action.buttonLabel,
        description: action.description ? `${action.description}\n\n${details}` : details,
        signal: proof.signal, assertCurrent,
        run: signal => action.run({ input: JSON.parse(json), chatId, signal, assertCurrent: () => { signal.throwIfAborted(); assertCurrent(); } }),
      });
      void card.completed.then(async status => {
        proof.dispose();
        try { assertChat(); } catch { return; }
        if (status === "cancelled" || status === "expired") return;
        const message = status === "completed" ? "Action completed." : "Action did not complete. Check the result before retrying.";
        if (options.reportAction) await options.reportAction(chatId, card.id, title, message);
        else interactions.notify(chatId, `${title} — ${message}`, status === "completed" ? "info" : "warning");
      }).catch(() => {});
      return { status: "offered", id: card.id };
    } catch (error) { proof.dispose(); throw error; }
  };
  return Object.freeze({ "plugin.metadata": metadata, "promi.confirm": confirm, "promi.interactive": interactive, "promi.actions.offer": offerAction });
}
