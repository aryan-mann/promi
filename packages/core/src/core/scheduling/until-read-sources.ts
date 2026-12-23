import { schema, type Extension, type JsonValue, type ToolRegistration } from "@promi/runtime/native";
import type { NativeSourceGuard } from "../vault/private-authority.js";

export type UntilReadRegistration = Readonly<{ extension: Extension; tool: ToolRegistration }>;
export const UNTIL_FILESYSTEM_NAMES = Object.freeze(["read", "ls"]);
/** This plan is HOST-compiled explicit approval of exact resource URIs on an
 * already approved connection. Never derive it from server readOnlyHint, a tool
 * description, arbitrary tools/list names, or model/plugin arguments. The source
 * is borrowed from the SAME connection owner's actual config/approval pin. */
export interface NativeUntilMcpResources {
  readonly namespace: string;
  readonly uris: readonly string[];
  /** Original explicit URI-policy approval incarnation; removing an approved
   * URI must revoke this pin even if the connection itself does not reload. */
  readonly approval: Pick<NativeSourceGuard, "signal" | "assertCurrent" | "assertFresh">;
  current(): Readonly<{ extension: Extension;
    /** Actual transport/private owner classification, not server annotations.
     * Private transports require an original-owner all-channel redactor which
     * this visible source cohort does not expose; they remain unsupported. */
    credentialMode: "none" | "private-owner";
    source: Pick<NativeSourceGuard, "signal" | "assertCurrent" | "assertFresh"> }> | undefined;
}
const owners = new WeakSet<object>();
function denied(): never { throw new Error("Until read source is not supported, approved or current"); }
export function assertNativeUntilReadSources(value: NativeUntilReadSources): void {
  if (!owners.has(value)) denied();
}
export type NativeUntilReadSources = ReturnType<typeof createNativeUntilReadSources>;
/** Select real registration OBJECTS, not execute callbacks. No tools are created,
 * copied, wrapped, registered or invoked here. SDK nested ToolTask resolves them.
 * Getters must return the ordinary installed owner objects, not another runtime. */
export function createNativeUntilReadSources(o: {
  filesystem: Extension;
  mcpResources?: readonly NativeUntilMcpResources[];
}) {
  if (o.filesystem.name !== "promi.filesystem" || UNTIL_FILESYSTEM_NAMES.some(name =>
    o.filesystem.tools?.filter(tool => tool.name === name).length !== 1)) denied();
  const mcp = (o.mcpResources ?? []).map(plan => ({ ...plan, uris: Object.freeze([...new Set(plan.uris)]) }));
  if (new Set(mcp.map(plan => plan.namespace)).size !== mcp.length || mcp.some(plan =>
    !/^[a-z][a-z0-9-]{0,15}$/.test(plan.namespace) || !plan.uris.length || plan.uris.length > 128 ||
    plan.uris.some(uri => !uri || uri.length > 4096 || /[\0\r\n]/.test(uri)))) denied();
  const tools = Object.freeze([...UNTIL_FILESYSTEM_NAMES,
    ...mcp.map(plan => `mcp__${plan.namespace}__resources_read`)]);
  if (tools.length > 60) denied();
  function snapshot(): UntilReadRegistration[] {
    const result: UntilReadRegistration[] = [];
    const append = (extension: Extension, names: readonly string[]) => {
      for (const tool of extension.tools ?? []) if (names.includes(tool.name)) result.push({ extension, tool });
    };
    append(o.filesystem, UNTIL_FILESYSTEM_NAMES);
    for (const plan of mcp) {
      // A revoked/unavailable optional source is absent, not an enabled no-op and
      // not a reason to disable unrelated ordinary filesystem checks.
      try {
        const current = plan.current();
        if (!current || current.credentialMode !== "none") continue;
        plan.approval.signal.throwIfAborted(); plan.approval.assertCurrent();
        current.source.signal.throwIfAborted(); current.source.assertCurrent();
        const extension = current.extension;
        if (extension.name !== `mcp.source.${plan.namespace}`) denied();
        append(extension, [`mcp__${plan.namespace}__resources_read`]);
      } catch { /* The unsupported source remains absent from this generation. */ }
    }
    if (new Set(result.map(r => r.tool.name)).size !== result.length) denied();
    return result;
  }
  function registration(name: string): UntilReadRegistration {
    return snapshot().find(item => item.tool.name === name) ?? denied();
  }
  function source(name: string) {
    registration(name);
    const plan = mcp.find(item => name === `mcp__${item.namespace}__resources_read`);
    if (plan) {
      const current = plan.current(); if (!current || current.credentialMode !== "none") return denied();
      current.source.signal.throwIfAborted(); current.source.assertCurrent();
      if (current.extension !== registration(name).extension) return denied();
      const original = current.source, approval = plan.approval;
      return Object.freeze({ signal: AbortSignal.any([original.signal, approval.signal]),
        assertCurrent() { original.signal.throwIfAborted(); approval.signal.throwIfAborted(); original.assertCurrent(); approval.assertCurrent(); },
        async assertFresh() { await original.assertFresh(); await approval.assertFresh(); original.assertCurrent(); approval.assertCurrent(); },
      });
    }
    return undefined;
  }
  function assertArguments(name: string, value: unknown) {
    registration(name);
    if (!value || typeof value !== "object" || Array.isArray(value)) denied();
    if ("requestApproval" in value && value.requestApproval !== false && value.requestApproval !== undefined) denied();
    const plan = mcp.find(item => name === `mcp__${item.namespace}__resources_read`);
    if (plan && (Object.keys(value).length !== 1 || !("uri" in value) || typeof value.uri !== "string" || !plan.uris.includes(value.uri))) denied();
  }
  const validators = new WeakMap<ToolRegistration, ReturnType<typeof schema.compile>>();
  function assertStructured(name: string, value: JsonValue | undefined) {
    const tool = registration(name).tool;
    if (tool.structuredOutputSchema === undefined) return;
    let validator = validators.get(tool);
    if (!validator) { validator = schema.compile(tool.structuredOutputSchema, { unresolvedRefs: "reject" }); validators.set(tool, validator); }
    // Validate the ACTUAL sanitized value against the ORIGINAL runtime schema.
    // A changed pattern/enum cannot be hidden behind a representative surrogate.
    if (value === undefined || !validator.check(value)) denied();
  }
  function sourceGuards(registrations: readonly UntilReadRegistration[]) {
    return mcp.flatMap(plan => {
      const expected = registrations.find(r => r.tool.name === `mcp__${plan.namespace}__resources_read`);
      if (!expected) return []; // optional source absent BEFORE the original capture
      const current = plan.current();
      if (!current || current.credentialMode !== "none" || current.extension !== expected.extension) return denied();
      current.source.signal.throwIfAborted(); plan.approval.signal.throwIfAborted();
      current.source.assertCurrent(); plan.approval.assertCurrent(); return [current.source, plan.approval];
    });
  }
  const result = Object.freeze({ tools, snapshot, registration, source, sourceGuards, assertArguments, assertStructured });
  owners.add(result); return result;
}
