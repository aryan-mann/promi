import { lstat, realpath, open } from "node:fs/promises";
import { constants, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { AppPaths } from "@promi/config";
import { createUntilCodemode, parseCheckResult, type PromiRuntime, type createSchedules, type CheckResult } from "@promi/runtime";
import { defineExtension, defineTool, schema as s, type JsonValue, type ToolExecutionApi, type ToolExecutionResult } from "@promi/runtime/native";
import type { NativeScheduleSourceOwners } from "./schedule-lease.js";
import { NativeUntilTaskAuthority } from "./until-task-authority.js";
import type { NativePrivateAuthority } from "../vault/private-authority.js";
import { approvedUntilSource, type NativeUntilAdmission } from "./wait-tools.js";
import { credentialLiteralVariants, redactCredentialLiterals } from "../security/unattended.js";
import { untilObservation, runUntilBash } from "./until-bash.js";
import type { BashSupervisor } from "../bash/supervisor.js";
import { redactSecrets } from "../security/judge.js";
import { assertNativeUntilReadSources, type NativeUntilReadSources } from "./until-read-sources.js";

/** Optional extras ONLY; not the complete until catalogue. Ordinary read/ls and
 * explicit public MCP resource names come from readSources. */
export const NATIVE_UNTIL_TOOLS = Object.freeze(["until_file_state", "until_text_contains"]);
const failure = (): ToolExecutionResult => ({ output: [], isError: true,
  diagnostics: [{ severity: "error", code: "machine_failed", message: "Restricted check failed" }] });
function denied(): never { throw new Error("Restricted observation unavailable"); }
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`);
};

/** Production native until composition: ORIGINAL ordinary read/ls and audited
 * optional registrations execute through the SDK nested ToolTask bridge. The two
 * scalar observations below are extras, not substitutes for ordinary tools.
 * All text/program channels are bounded and redacted; source/role/trust proofs
 * stay with the original native check through final publication. */
export function createNativePlatformUntil(o: {
  paths: AppPaths;
  sourceOwners: NativeScheduleSourceOwners;
  privateAuthority: NativePrivateAuthority;
  /** Actual ordinary registrations; never another read/ls implementation. */
  readSources: NativeUntilReadSources;
  supervisor?: BashSupervisor;
  assertAdmission(): void;
}) {
  assertNativeUntilReadSources(o.readSources);
  const tools = Object.freeze([...o.readSources.tools, ...NATIVE_UNTIL_TOOLS, ...(o.supervisor ? ["until_bash"] : [])]);
  let authority: NativeUntilTaskAuthority | undefined;
  let runtime: PromiRuntime | undefined;
  let closed = false;
  // These are host-owned non-public roots, not a list submitted by a model.
  const privateRoots = [resolve(o.paths.root), resolve(o.paths.home, ".ssh"), resolve(o.paths.home, ".aws"),
    resolve(o.paths.home, ".config"), resolve(o.paths.home, ".pi"), resolve(o.paths.home, ".gnupg")].flatMap(path => {
      try { return [path, realpathSync(path)]; } catch { return [path]; }
    });
  function assertPath(path: string) {
    if (!path || path.length > 4096 || /[\0\r\n]/.test(path) || (isAbsolute(path) && privateRoots.some(root => inside(root, resolve(path)))) ||
        /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.promi(?:-dev)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|auth\.json|credentials(?:\.[^\\/]*)?|id_rsa|id_ed25519|vault(?:\.[^\\/]*)?|config\.json)(?:$|[\\/])/i.test(path)) denied();
  }
  const credentials = new Set<string>();
  function literals() {
    if (closed || o.sourceOwners.config.unreadable()) denied();
    const current = [o.sourceOwners.config.githubTokenForSandbox(),
      ...o.sourceOwners.config.credentialRoutesForSandbox().map(route => route.value),
      ...Object.entries(process.env).filter(([key]) => /auth|cookie|credential|key|password|secret|session|token/i.test(key)).map(([, value]) => value)];
    for (const value of current) if (typeof value === "string" && value.length) credentials.add(value);
    // Never silently evict a rotated literal while old durable source may exist.
    if (credentials.size > 4096) denied();
    return [...credentials];
  }
  function assertPublic(value: string) {
    if (closed) denied();
    if (credentialLiteralVariants(literals()).some(secret => value.includes(secret))) denied();
    // Reject private root literals BEFORE scheduler/memo persistence. Paths passed
    // later by computed code are independently rejected by the adapter.
    if (privateRoots.some(root => value.includes(root))) denied();
  }
  function redactText(text: string) {
    return redactSecrets(redactCredentialLiterals(text, literals()));
  }
  function clean(value: unknown, depth = 0): JsonValue {
    if (depth > 16) denied();
    if (typeof value === "string") return redactText(value);
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number") { if (!Number.isFinite(value)) denied(); return value; }
    if (Array.isArray(value)) { if (value.length > 1024) denied(); return value.map(item => clean(item, depth + 1)); }
    if (typeof value !== "object" || value === null ||
        (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return denied();
    const entries = Object.entries(value);
    if (entries.length > 1024) denied();
    const result: Record<string, JsonValue> = Object.create(null);
    for (const [key, item] of entries) {
      const safe = redactText(key);
      if (Object.hasOwn(result, safe)) denied();
      result[safe] = clean(item, depth + 1);
    }
    return result;
  }
  async function sanitizeMachine(value: CheckResult): Promise<CheckResult> {
    if (closed) denied();
    const safe = clean(value);
    if (Buffer.byteLength(JSON.stringify(safe), "utf8") > 8192) denied();
    return parseCheckResult(safe);
  }
  async function authorizedFile(name: string, path: string, api: ToolExecutionApi, ctx: Parameters<ToolExecutionApi["agent"]>[0]) {
    if (!runtime || !authority || closed) return denied();
    const proof = await authority.provePolicy(api, name, ctx);
    const check = () => { ctx.abortSignal?.throwIfAborted(); proof.guard.assertCurrent(); if (closed) denied(); };
    check(); assertPublic(path);
    const row = o.sourceOwners.store.get(proof.publicId);
    if (!row || row.archived || o.sourceOwners.store.projectForChat(proof.publicId)?.project.archived || o.sourceOwners.trustedDirectories.unreadable()) return denied();
    const agent = await api.agent(ctx); check();
    const policy = o.sourceOwners.trustedDirectories.policy(proof.publicId,
      () => o.sourceOwners.store.get(proof.publicId)?.trustedDirectories ?? [], agent.cwd);
    const absolute = resolve(agent.cwd ?? o.paths.workspaceDir, policy.expandPath(path)); assertPath(absolute);
    // Missing leaves require an existing canonical readable parent. No textual
    // root-prefix test and no write grant substitutes for actual read trust.
    const parent = policy.resolveTrustedPath(dirname(absolute), "read"); assertPath(parent); check();
    const target = resolve(parent, relative(dirname(absolute), absolute)); assertPath(target);
    return { check, policy, target };
  }
  const observationSchema = s.obj({ exists: s.bool(), bytes: s.int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }) });
  const tool = defineTool({ name: "until_file_state", callers: ["tools"], replay: "safe",
    description: "Restricted until observation of a trusted regular file: {exists, bytes}. No content, private paths or side effects.",
    parameters: s.obj({ path: s.str({ minLength: 1, maxLength: 4096 }) }), structuredOutputSchema: observationSchema,
    async execute({ path }, api, ctx) {
      const { target, check, policy } = await authorizedFile("until_file_state", path, api, ctx);
      try {
        const stat = await lstat(target); check();
        if (!stat.isFile() || stat.isSymbolicLink()) return denied();
        const canonical = await realpath(target); check(); assertPath(canonical);
        if (policy.resolveTrustedPath(canonical, "read") !== canonical) return denied();
        const value = { exists: true, bytes: stat.size };
        if (!Number.isSafeInteger(value.bytes) || value.bytes < 0) return denied();
        check(); return { output: [], structuredOutput: value };
      } catch (error) {
        check();
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
          // Trust resolver must have authorized the existing canonical ancestor;
          // an unknown/untrusted missing path is NOT an existence observation.
          return { output: [], structuredOutput: { exists: false, bytes: 0 } };
        }
        return failure();
      }
    },
  });
  const contains = defineTool({ name: "until_text_contains", callers: ["tools"], replay: "safe",
    description: "Test whether a trusted UTF-8 regular file of at most 64 KiB contains public text. Returns {matches}; never returns contents. Credentials are redacted before matching.",
    parameters: s.obj({ path: s.str({ minLength: 1, maxLength: 4096 }), text: s.str({ minLength: 1, maxLength: 1000 }) }),
    structuredOutputSchema: s.obj({ matches: s.bool() }),
    async execute({ path, text }, api, ctx) {
      const { target, check, policy } = await authorizedFile("until_text_contains", path, api, ctx);
      assertPublic(text);
      try {
        const canonical = await realpath(target); check(); assertPath(canonical);
        if (canonical !== target || policy.resolveTrustedPath(canonical, "read") !== canonical) return denied();
        // NOFOLLOW refuses a changed leaf symlink; parent canonical/trust checks
        // are defense in depth, not an OS sandbox against external directory swaps.
        const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          check(); const info = await file.stat(); check();
          if (!info.isFile() || info.size > 65536) return denied();
          const buffer = Buffer.alloc(65537); let length = 0;
          while (length < buffer.length) {
            check(); const chunk = await file.read(buffer, length, buffer.length - length, length); check();
            if (!chunk.bytesRead) break; length += chunk.bytesRead;
          }
          if (length > 65536) return denied();
          const raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
          if (raw.includes("\0")) return denied();
          // The only value leaving this invocation is a boolean over redacted
          // public text. No raw content is logged, memoed, output or persisted.
          const matches = redactText(raw).includes(text);
          check(); return { output: [], structuredOutput: { matches } };
        } finally { await file.close(); }
      } catch { check(); return failure(); }
    },
  });
  const bash = defineTool({ name: "until_bash", callers: ["tools"], replay: "safe",
    description: "Run one literal read-only Bash observation", parameters: s.obj({ command: s.str({ minLength: 1, maxLength: 2048 }) }),
    structuredOutputSchema: s.obj({ output: s.str(), exitCode: s.int() }),
    async execute({ command }, api, ctx) {
      if (!o.supervisor || !runtime || !authority || closed) return denied();
      const proof = await authority.provePolicy(api, "until_bash", ctx);
      const task = await runtime.engine.getTask(proof.accepted.scope.taskId, ctx);
      const args = task?.input;
      if (!args || typeof args !== "object" || Array.isArray(args)) return denied();
      const approval = approvedUntilSource(args.args);
      if (!approval.code.includes(JSON.stringify(command)) && !approval.code.includes("'" + command + "'")) return denied();
      const agent = await api.agent(ctx);
      const cwd = agent.cwd ?? o.paths.workspaceDir;
      const trust = o.sourceOwners.trustedDirectories.policy(proof.publicId,
        () => o.sourceOwners.store.get(proof.publicId)?.trustedDirectories ?? [], cwd);
      const base = trust.resolveTrustedPath(cwd, "read"); assertPath(base);
      const observation = untilObservation(command, value => {
        assertPublic(value);
        const absolute = resolve(base, trust.expandPath(value)); assertPath(absolute);
        try { const canonical = trust.resolveTrustedPath(absolute, "read"); assertPath(canonical); return canonical; }
        catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
          const parent = trust.resolveTrustedPath(dirname(absolute), "read"); assertPath(parent);
          return resolve(parent, relative(dirname(absolute), absolute));
        }
      }, approval.hosts);
      proof.guard.assertCurrent();
      const result = await runUntilBash({ supervisor: o.supervisor, chat: proof.publicId, cwd: base, readRoots: trust.readRoots(), observation,
        signal: AbortSignal.any([proof.guard.signal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]),
        redact: redactText });
      proof.guard.assertCurrent();
      return { output: [], structuredOutput: result };
    },
  });
  const adapters = defineExtension({ name: "promi.until-observations", tools: [tool, contains, ...(o.supervisor ? [bash] : [])] });
  const machine = createUntilCodemode({ mode: "product", version: "promi-approved-progress-1", tools,
    readApprovedSource: args => approvedUntilSource(args).code,
    toolAlias: name => name === bash.name ? "bash" : name,
    assertSource: assertPublic,
    async assertArguments(name, args) {
      // Reject private/credential-bearing arguments BEFORE SDK nested input
      // persistence. Native still validates the exact original schema/value.
      const serialized = JSON.stringify(args); if (typeof serialized !== "string") denied(); assertPublic(serialized);
      if (name === bash.name) {
        if (!args || typeof args !== "object" || Array.isArray(args) || !("command" in args) || typeof args.command !== "string") return denied();
        assertPublic(args.command);
        return;
      }
      if (!NATIVE_UNTIL_TOOLS.includes(name)) {
        o.readSources.assertArguments(name, args);
        if (args && typeof args === "object" && !Array.isArray(args) && "path" in args && typeof args.path === "string") assertPath(args.path);
        return;
      }
      if (!args || typeof args !== "object" || Array.isArray(args) || !("path" in args) || typeof args.path !== "string" ||
          !args.path.length || args.path.length > 4096 || /[\0\r\n]/.test(args.path)) denied();
      if (name === tool.name) { if (Object.keys(args).length !== 1) denied(); }
      else if (name === contains.name) {
        if (Object.keys(args).length !== 2 || !("text" in args) || typeof args.text !== "string" || !args.text.length || args.text.length > 1000) denied();
        assertPublic(args.text);
      } else denied();
      assertPublic(args.path); assertPath(args.path);
    },
    async sanitizeToolResult(result, _ctx, name): Promise<ToolExecutionResult> {
      // Whitelist reconstruction drops EVERY adapter/hook-owned channel: output,
      // details, diagnostics text, images, usage, control, files and arbitrary keys.
      // The sole accepted program return has an exact scalar-only runtime schema.
      if (!result || typeof result !== "object" || Array.isArray(result) || result.isError === true) return failure();
      if (name === bash.name) {
        const value = result.structuredOutput;
        if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.output !== "string" || typeof value.exitCode !== "number") return failure();
        return { output: [], structuredOutput: { output: redactText(value.output), exitCode: value.exitCode } };
      }
      if (name !== "codemode_check" && !NATIVE_UNTIL_TOOLS.includes(name)) {
        o.readSources.registration(name); // exact currently audited source, not hints
        const output: { type: "text"; text: string }[] = [];
        if (result.output !== undefined) {
          if (!Array.isArray(result.output)) return failure();
          for (const item of result.output) {
            if (!item || typeof item !== "object" || Array.isArray(item) || item.type !== "text" || typeof item.text !== "string") return failure();
            output.push({ type: "text", text: redactText(item.text) });
          }
        }
        // Reject opaque binary/image/resource payloads rather than retaining an
        // unredactable channel or substituting a schema-incompatible placeholder.
        function assertTextData(value: JsonValue, depth = 0): void {
          if (depth > 16) denied();
          if (!value || typeof value !== "object") return;
          if (Array.isArray(value)) { value.forEach(item => assertTextData(item, depth + 1)); return; }
          if (value.type === "image" || value.type === "audio" || "blob" in value ||
              (typeof value.mimeType === "string" && !value.mimeType.startsWith("text/") && value.mimeType !== "application/json")) denied();
          Object.values(value).forEach(item => assertTextData(item, depth + 1));
        }
        if (result.structuredOutput !== undefined) assertTextData(result.structuredOutput);
        const structuredOutput = result.structuredOutput === undefined ? undefined : clean(result.structuredOutput);
        o.readSources.assertStructured(name, structuredOutput);
        // Details, diagnostics, images, usage/control and side-channel fields are
        // deliberately discarded. Both program output and model text are redacted.
        const safe = { output, ...(structuredOutput === undefined ? {} : { structuredOutput }) };
        if (Buffer.byteLength(JSON.stringify(safe), "utf8") > 32768) return failure();
        return safe;
      }
      const value = result.structuredOutput;
      // Root codemode_check uses this SAME sanitizer too. Preserve only its
      // genuine bounded machine return, not output or callback-owned details.
      if (name === "codemode_check") return { output: [], structuredOutput: await sanitizeMachine(parseCheckResult(value)) };
      if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.matches === "boolean") {
        return { output: [], structuredOutput: { matches: value.matches } };
      }
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 2 ||
          typeof value.exists !== "boolean" || typeof value.bytes !== "number" || !Number.isSafeInteger(value.bytes) || value.bytes < 0) return failure();
      return { output: [], structuredOutput: { exists: value.exists, bytes: value.bytes } };
    }, sanitizeMachine,
  });
  const admission: NativeUntilAdmission = Object.freeze({ name: "native-read-only", evaluator: machine.check, owner: machine,
    arguments: (code: string) => machine.prepare(code),
    async preflight(_tx: Parameters<NativeUntilAdmission["preflight"]>[0], input: Parameters<NativeUntilAdmission["preflight"]>[1]) {
      o.assertAdmission(); machine.prepare(input.code);
    },
  });
  type ReadApi = Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">;
  type Ctx = Parameters<ToolExecutionApi["agent"]>[0];
  async function authorizeRead(api: ReadApi, ctx: Ctx) {
    if (!runtime || !authority || closed) return denied();
    o.privateAuthority.assertTask(api.taskId, api.models); ctx.abortSignal?.throwIfAborted();
    // The name/arguments come from the ACTUAL native task record, never a caller
    // alias or reconstructed execution API. provePolicy authenticates the exact
    // Models bearer and original Calls/NestedCallDoc path BEFORE any file I/O.
    const task = await runtime.engine.getTask(api.taskId, ctx), input = task?.input;
    if (!input || typeof input !== "object" || Array.isArray(input) || !input.call || typeof input.call !== "object" ||
        Array.isArray(input.call) || typeof input.call.name !== "string") return denied();
    const name = input.call.name;
    o.readSources.assertArguments(name, input.call.arguments); assertPublic(JSON.stringify(input.call.arguments));
    const proof = await authority.provePolicy(api, name, ctx);
    const expected = o.readSources.registration(name);
    const registration = runtime.captureHostRegistration(expected.extension.name, expected.extension);
    const original = o.readSources.source(name);
    const retained = o.privateAuthority.retainSource(api.taskId, "promi.until.read-source", signal => {
      const combined = AbortSignal.any([signal, registration.signal, proof.guard.signal, ...(original ? [original.signal] : [])]);
      const assertCurrent = () => {
        combined.throwIfAborted(); registration.assertCurrent(); proof.guard.assertCurrent(); original?.assertCurrent();
        if (closed) denied();
      };
      return { signal: combined, assertCurrent,
        assertFresh: async () => { assertCurrent(); await original?.assertFresh(); assertCurrent(); }, dispose() {} };
    });
    retained.assertCurrent(); ctx.abortSignal?.throwIfAborted();
    const conversation = await runtime.engine.conversation(proof.executionConversationId, ctx);
    const agent = await conversation?.agent(ctx); retained.assertCurrent();
    if (!agent) return denied();
    const row = o.sourceOwners.store.get(proof.publicId);
    if (!row || row.archived || o.sourceOwners.store.projectForChat(proof.publicId)?.project.archived || o.sourceOwners.trustedDirectories.unreadable()) return denied();
    const cwd = agent.cwd ?? o.paths.workspaceDir;
    const policy = o.sourceOwners.trustedDirectories.policy(proof.publicId,
      () => o.sourceOwners.store.get(proof.publicId)?.trustedDirectories ?? [], cwd);
    function readPath(path: string) {
      retained.assertCurrent(); assertPublic(path);
      const absolute = resolve(cwd, policy.expandPath(path)); assertPath(absolute);
      const canonical = policy.resolveTrustedPath(absolute, "read"); assertPath(canonical);
      retained.assertCurrent(); return canonical;
    }
    return { name, publicId: proof.publicId, cwd, signal: retained.signal, assertCurrent: retained.assertCurrent, readPath };
  }
  async function authorizeFilesystem(request: { operation: string; path: string; requestApproval?: boolean }, api: ReadApi, ctx: Ctx) {
    const proof = await authorizeRead(api, ctx);
    if (request.requestApproval === true || !((proof.name === "read" && request.operation === "read") ||
        (proof.name === "ls" && request.operation === "list"))) return denied();
    const path = proof.readPath(request.path); proof.assertCurrent(); return { ...proof, path };
  }
  return {
    machine, adapters, admission, authorizeRead, authorizeFilesystem,
    /** Runtime extensions MUST already include these exact objects. Parent must
     * wire durableSecurity.until and model-use denial BEFORE calling resume. */
    bind(actual: PromiRuntime, schedules: ReturnType<typeof createSchedules>) {
      if (runtime || closed) denied();
      // Fail binding, rather than advertise an evaluator whose registrations were
      // omitted or replaced by a deferred wrapper in bootstrap.
      actual.captureHostRegistration(machine.extension.name, machine.extension).assertCurrent();
      actual.captureHostRegistration(adapters.name, adapters).assertCurrent();
      runtime = actual;
      actual.bindLifecycle(machine); machine.bindSchedules(schedules, admission.name);
      authority = new NativeUntilTaskAuthority({ runtime: actual, schedules, privateAuthority: o.privateAuthority,
        tools, allowUnavailableReadSources: true,
        registrationSources: captured => o.readSources.sourceGuards(captured),
        get registrations() { return [
          { extension: machine.extension, tool: machine.extension.tools![0]! }, { extension: adapters, tool }, { extension: adapters, tool: contains },
          ...(o.supervisor ? [{ extension: adapters, tool: bash }] : []),
          ...o.readSources.snapshot(),
        ]; } });
      machine.bindTaskAuthority(authority);
      return authority;
    },
    authority() { if (!authority || closed) return denied(); return authority; },
    /** AFTER runtime.close() has joined actual native/VM tasks. */
    async close() { closed = true; authority?.close(); await machine.close(); credentials.clear(); },
  };
}
