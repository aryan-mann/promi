import type { DatabaseSync } from "node:sqlite";
import { openPrivateSqliteDatabase } from "@promi/runtime/node";
import { installNativePolicyEpochs, nativePolicyStamp } from "./policy-epochs.js";
import jsonLogic from "json-logic-js";
import {
  BASH_SAFETY_SEED_MARKER,
  BUILT_IN_TOOL_POLICIES,
  EMPTY_TOOL_POLICY_STATE,
  POLICY_REGEX_INPUT_LIMIT,
  STARTER_TOOL_POLICIES,
  chatToolPolicyOverridesSchema,
  compilePolicyRegex,
  effectiveActivePolicyIds,
  isJudgeRule,
  namedToolPolicySchema,
  toolPolicyRuleKind,
  toolPolicyStateSchema,
  type ChatToolPolicyOverrides,
  type JudgeToolPolicyRule,
  type NamedToolPolicy,
  type ToolPolicyRule,
  type ToolPolicyRuleOutcome,
  type ToolPolicyState,
} from "@promi/protocol";

/** Glob matching without backtracking regexes. Only * and ? are special. */
export function toolSelectorMatches(pattern: string, name: string): boolean {
  let p = 0, n = 0, star = -1, retry = 0;
  while (n < name.length) {
    if (pattern[p] === "?" || pattern[p] === name[n]) { p++; n++; }
    else if (pattern[p] === "*") { star = p++; retry = n; }
    else if (star >= 0) { p = star + 1; n = ++retry; }
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

/** Collapse whitespace (including line continuations) so patterns see one canonical spacing. */
export function normalizeCommand(command: string): string {
  return command
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** Truncate on a code-point boundary with an ellipsis. */
export function clip(text: string, limit: number): string {
  const points = Array.from(text);
  return points.length <= limit ? text : `${points.slice(0, Math.max(0, limit - 1)).join("")}…`;
}

/** The Bash command a call runs, when the call is Bash. */
export function bashCommandOf(tool: string, args: unknown, aliases: readonly string[] = []): string | undefined {
  if (tool !== "bash" && !aliases.includes("bash")) return undefined;
  const command = args && typeof args === "object" ? (args as { command?: unknown }).command : undefined;
  return typeof command === "string" ? command : undefined;
}

// `regex` is evaluated by json-logic-js like any other operator. Patterns are literal strings
// validated at save time; compiled expressions are cached because policies are re-read per call.
const compiled = new Map<string, RegExp | null>();
let matchCollector: string[] | undefined;
jsonLogic.add_operation("regex", (value: unknown, pattern: unknown) => {
  if (typeof value !== "string" || typeof pattern !== "string") return false;
  let expression = compiled.get(pattern);
  if (expression === undefined) {
    try {
      expression = compilePolicyRegex(pattern);
    } catch {
      expression = null; // Rejected at save time; a stored bad pattern never matches.
    }
    if (compiled.size > 2_000) compiled.clear();
    compiled.set(pattern, expression);
  }
  if (!expression) return false;
  const match = expression.exec(value.length > POLICY_REGEX_INPUT_LIMIT ? value.slice(0, POLICY_REGEX_INPUT_LIMIT) : value);
  if (match) matchCollector?.push(match[0]);
  return match !== null;
});

/** A policy with its rules, ready to evaluate. */
export interface ResolvedToolPolicy {
  id: string;
  name: string;
  builtIn: boolean;
  rules: readonly ToolPolicyRule[];
}

export interface JudgeTarget {
  policyId: string;
  policyName: string;
  rule: JudgeToolPolicyRule;
}

/** The synchronous part of a decision (steps 2–5): everything except the judge. */
export interface PolicyEvaluation {
  denies: ToolPolicyRuleOutcome[];
  asks: ToolPolicyRuleOutcome[];
  judge: JudgeTarget[];
}

function assertBoundedArguments(args: unknown): void {
  // Bound work independently of Pi and reject unsafe/non-JSON inputs before the library sees them.
  const pending: Array<{ value: unknown; depth: number }> = [{ value: args, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const item = pending.pop();
    if (!item) break;
    if (++nodes > 10_000 || item.depth > 40) throw new Error("Arguments are too complex");
    if (typeof item.value === "object" && item.value !== null) {
      const values = Object.values(item.value);
      if (values.length > 10_000) throw new Error("Arguments are too complex");
      pending.push(...values.map((value) => ({ value, depth: item.depth + 1 })));
    }
  }
  if (JSON.stringify(args)?.length > 1_000_000) throw new Error("Arguments are too large");
}

/**
 * Evaluate deny, allow-list, and ask rules, and collect the judge rules that apply. Policies only
 * restrict an already-authorized tool; they never grant tools or rewrite arguments.
 */
export function evaluatePolicies(
  policies: readonly ResolvedToolPolicy[], tool: string, args: unknown, aliases: readonly string[] = [],
): PolicyEvaluation {
  const evaluation: PolicyEvaluation = { denies: [], asks: [], judge: [] };
  if (!policies.length) return evaluation;
  const names = [tool, ...aliases];
  const command = bashCommandOf(tool, args, aliases);
  const data = { tool, args, command: command === undefined ? null : normalizeCommand(command) };
  for (const policy of policies) {
    const base = { policyId: policy.id, policyName: policy.name };
    try {
      assertBoundedArguments(args);
      const applicable = policy.rules.filter((rule) =>
        rule.tools.some((selector) => names.some((name) => toolSelectorMatches(selector, name))));
      const matches = (rule: ToolPolicyRule): { matched: boolean; text?: string } => {
        if (rule.when === undefined) return { matched: true };
        matchCollector = [];
        try {
          const matched = jsonLogic.truthy(jsonLogic.apply(rule.when as jsonLogic.RulesLogic, data));
          const text = matchCollector[0];
          return text === undefined ? { matched } : { matched, text };
        } finally {
          matchCollector = undefined;
        }
      };
      const outcome = (rule: ToolPolicyRule, verdict: "ask" | "deny", text?: string): ToolPolicyRuleOutcome => ({
        ...base,
        ruleId: rule.id,
        kind: toolPolicyRuleKind(rule),
        verdict,
        ...(text !== undefined ? { detail: `matched \`${clip(text.trim(), 120)}\`` } : {}),
      });
      let allowRules = 0;
      let allowed = false;
      for (const rule of applicable) {
        if (isJudgeRule(rule)) {
          if (matches(rule).matched) evaluation.judge.push({ ...base, rule });
          continue;
        }
        if (rule.effect === "allow") {
          allowRules++;
          if (!allowed && matches(rule).matched) allowed = true;
          continue;
        }
        const result = matches(rule);
        if (result.matched) (rule.effect === "deny" ? evaluation.denies : evaluation.asks).push(outcome(rule, rule.effect, result.text));
      }
      if (allowRules > 0 && !allowed) {
        evaluation.denies.push({ ...base, ruleId: "(allow list)", kind: "logic", verdict: "deny", detail: "no allow rule matched these arguments" });
      }
    } catch {
      evaluation.denies.push({ ...base, ruleId: "(evaluation)", kind: "logic", verdict: "deny", detail: "the policy couldn't be evaluated safely", error: "evaluation failed" });
    }
  }
  return evaluation;
}

/** The sentence the model sees when a rule denies a call. */
export function describeDenial(outcome: ToolPolicyRuleOutcome): string {
  const rule = outcome.ruleId.startsWith("(") ? "" : ` rule '${outcome.ruleId}'`;
  return `Denied by '${outcome.policyName}'${rule}${outcome.detail ? `: ${outcome.detail}` : ""}. If the user wants this to run, they can turn '${outcome.policyName}' off for this chat.`;
}

export class ToolPolicyConflictError extends Error {}

const LEGACY_TABLE = "tool_policy_settings";
// Stored legacy identifiers are only read during profile migration.
const LEGACY_DECISION_ID = "jev-checks";
const LEGACY_DECISION_ORIGIN = `promi:${LEGACY_DECISION_ID}`;
const LEGACY_DECISION_MARKER = `${LEGACY_DECISION_ID}@1`;
const DECISION_ORIGIN = "promi:decision-checks";

function migrateDecisionChecks(state: ToolPolicyState) {
  const starter = STARTER_TOOL_POLICIES.find(policy => policy.origin === DECISION_ORIGIN)!;
  const row = state.policies.find(policy => policy.origin === LEGACY_DECISION_ORIGIN);
  if (!row && !state.seeded.includes(LEGACY_DECISION_MARKER)) return;
  const id = row?.id.replace(new RegExp(`^${LEGACY_DECISION_ID}(?=-[0-9]+$|$)`), starter.policy.id);
  if (state.policies.some(policy => policy !== row && (policy.id === starter.policy.id || policy.id === id || policy.origin === starter.origin))) return { conflict: true as const };
  const moved = row && id && row.id !== id ? { from: row.id, to: id } : undefined;
  return {
    moved,
    state: {
      ...state,
      policies: state.policies.map(policy => policy === row ? { ...policy, id: id ?? policy.id, origin: starter.origin } : policy),
      activePolicyIds: state.activePolicyIds.map(active => moved && active === moved.from ? moved.to : active),
      seeded: [...new Set([...state.seeded.filter(marker => marker !== LEGACY_DECISION_MARKER), starter.marker])],
    },
  };
}

/**
 * Global security policies and per-chat overrides, in the existing product DB. One
 * revision-checked document; no Pi or plugin dependencies. The document lives in its own table so
 * an older build (which reads `tool_policy_settings`) is unaffected by v2 changes.
 */
export class ToolPolicyStore {
  private readonly database: DatabaseSync;
  private cached: ToolPolicyState | undefined;
  private cachedAuthority: string | undefined;
  private decisionChecksConflict = false;
  constructor(databaseFile: string) {
    this.database = openPrivateSqliteDatabase(databaseFile);
    this.database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL");
    this.database.exec(`CREATE TABLE IF NOT EXISTS security_policy_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL, document TEXT NOT NULL
    )`);
    this.database.exec(`CREATE TABLE IF NOT EXISTS chat_security_overrides (
      chat_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL
    )`);
    installNativePolicyEpochs(this.database);
    this.initialize();
  }

  /** Migrate the v1 document once, then seed shipped policies not yet offered to this profile. */
  private initialize(): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare("SELECT revision, document FROM security_policy_settings WHERE id = 1").get();
      let state: ToolPolicyState;
      if (typeof row?.document === "string") {
        state = toolPolicyStateSchema.parse(JSON.parse(row.document));
      } else {
        state = { ...structuredClone(EMPTY_TOOL_POLICY_STATE), ...this.legacyState() };
        this.database.prepare("INSERT INTO security_policy_settings VALUES (1, ?, ?)")
          .run(state.revision, JSON.stringify(state));
      }
      const migration = migrateDecisionChecks(state);
      this.decisionChecksConflict = migration?.conflict === true;
      const migrated = migration?.conflict === true ? undefined : migration;
      const current = migrated?.state ?? state;
      const seeded = seedShippedPolicies(current);
      if (migrated?.moved) this.renamePolicyOverrides(migrated.moved.from, migrated.moved.to);
      if (migrated || seeded) {
        const saved = { ...(seeded ?? current), revision: state.revision + 1 };
        this.database.prepare("UPDATE security_policy_settings SET revision = ?, document = ? WHERE id = 1")
          .run(saved.revision, JSON.stringify(toolPolicyStateSchema.parse(saved)));
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private renamePolicyOverrides(from: string, to: string): void {
    const update = this.database.prepare("UPDATE chat_security_overrides SET revision = ?, document = ? WHERE chat_id = ?");
    for (const row of this.database.prepare("SELECT chat_id, revision, document FROM chat_security_overrides").all()) {
      if (typeof row.chat_id !== "string" || typeof row.document !== "string" || typeof row.revision !== "number") continue;
      let overrides: ChatToolPolicyOverrides;
      try { overrides = chatToolPolicyOverridesSchema.parse({ ...JSON.parse(row.document), chatId: row.chat_id, revision: row.revision }); }
      catch { continue; }
      if (!Object.hasOwn(overrides.policies, from)) continue;
      const { [from]: enabled, ...policies } = overrides.policies;
      if (enabled !== undefined && !Object.hasOwn(policies, to)) policies[to] = enabled;
      update.run(row.revision + 1, JSON.stringify({ policies }), row.chat_id);
    }
  }

  private legacyState(): Pick<ToolPolicyState, "activePolicyIds" | "policies"> {
    const table = this.database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(LEGACY_TABLE);
    if (!table) return { activePolicyIds: [], policies: [] };
    const row = this.database.prepare(`SELECT document FROM ${LEGACY_TABLE} WHERE id = 1`).get();
    if (typeof row?.document !== "string") return { activePolicyIds: [], policies: [] };
    let legacy: { defaultPolicyId?: unknown; policies?: unknown };
    try {
      legacy = JSON.parse(row.document) as typeof legacy;
    } catch {
      return { activePolicyIds: [], policies: [] };
    }
    const reserved = new Set(BUILT_IN_TOOL_POLICIES.map((policy) => policy.name.toLowerCase()));
    const policies: NamedToolPolicy[] = [];
    for (const candidate of Array.isArray(legacy.policies) ? legacy.policies : []) {
      const parsed = namedToolPolicySchema.safeParse(candidate);
      if (!parsed.success) continue;
      const policy = parsed.data;
      if (reserved.has(policy.name.toLowerCase())) policy.name = `${policy.name} (yours)`.slice(0, 120);
      policies.push(policy);
    }
    const active = typeof legacy.defaultPolicyId === "string" && policies.some((policy) => policy.id === legacy.defaultPolicyId)
      ? [legacy.defaultPolicyId]
      : [];
    return { activePolicyIds: active, policies };
  }

  get decisionChecksMigrationConflict() { return this.decisionChecksConflict; }

  revision(): number {
    const row = this.database.prepare("SELECT revision FROM security_policy_settings WHERE id = 1").get();
    if (typeof row?.revision !== "number") throw new Error("Security policies are unavailable");
    return row.revision;
  }

  /** Native source/permission incarnation, including direct peer-SQL document ABA. */
  authorityRevision(chatId = ""): string {
    if (chatId) {
      const row = this.database.prepare("SELECT revision, document FROM chat_security_overrides WHERE chat_id = ?").get(chatId);
      if (row) {
        try {
          if (typeof row.document !== "string" || typeof row.revision !== "number") throw new Error();
          chatToolPolicyOverridesSchema.parse({ ...JSON.parse(row.document), chatId, revision: row.revision });
        } catch { throw new Error("Security policy overrides are unavailable"); }
      }
    }
    return nativePolicyStamp(this.database, chatId);
  }

  snapshot(): ToolPolicyState {
    const revision = this.revision(), authority = this.authorityRevision();
    if (this.cached?.revision === revision && this.cachedAuthority === authority) return structuredClone(this.cached);
    const row = this.database.prepare("SELECT document, revision FROM security_policy_settings WHERE id = 1").get();
    if (typeof row?.document !== "string") throw new Error("Security policies are unavailable");
    const state = toolPolicyStateSchema.parse(JSON.parse(row.document));
    if (state.revision !== row.revision) throw new Error("Security policy revision is inconsistent");
    this.cached = state;
    this.cachedAuthority = authority;
    return structuredClone(state);
  }

  replace(input: ToolPolicyState): ToolPolicyState {
    const state = structuredClone(toolPolicyStateSchema.parse(input));
    const saved = { ...state, revision: state.revision + 1 };
    const result = this.database.prepare(`UPDATE security_policy_settings SET revision = ?, document = ?
      WHERE id = 1 AND revision = ?`).run(saved.revision, JSON.stringify(saved), state.revision);
    if (!result.changes) throw new ToolPolicyConflictError("Security policies changed elsewhere. Reload before saving.");
    this.cached = saved;
    return structuredClone(saved);
  }

  chatOverrides(chatId: string): ChatToolPolicyOverrides {
    const row = this.database.prepare("SELECT revision, document FROM chat_security_overrides WHERE chat_id = ?").get(chatId);
    if (typeof row?.document !== "string" || typeof row.revision !== "number") {
      return { chatId, revision: 0, policies: {} };
    }
    const parsed = chatToolPolicyOverridesSchema.safeParse({ ...(JSON.parse(row.document) as object), chatId, revision: row.revision });
    return parsed.success ? parsed.data : { chatId, revision: row.revision, policies: {} };
  }

  /** Revision-checked; overrides for policies that no longer exist are dropped. */
  replaceChatOverrides(input: ChatToolPolicyOverrides): ChatToolPolicyOverrides {
    const parsed = chatToolPolicyOverridesSchema.parse(input);
    const known = new Set([...BUILT_IN_TOOL_POLICIES.map((policy) => policy.id), ...this.snapshot().policies.map((policy) => policy.id)]);
    const policies = Object.fromEntries(Object.entries(parsed.policies).filter(([id]) => known.has(id)));
    const saved = { chatId: parsed.chatId, revision: parsed.revision + 1, policies };
    const document = JSON.stringify({ policies });
    const result = parsed.revision === 0
      ? this.database.prepare("INSERT OR IGNORE INTO chat_security_overrides VALUES (?, 1, ?)").run(parsed.chatId, document)
      : this.database.prepare("UPDATE chat_security_overrides SET revision = ?, document = ? WHERE chat_id = ? AND revision = ?")
        .run(saved.revision, document, parsed.chatId, parsed.revision);
    if (!result.changes) throw new ToolPolicyConflictError("This chat's security settings changed elsewhere. Reload before saving.");
    return saved;
  }

  /** A forked, handed-off, or derived chat starts with its source chat's overrides. */
  copyChatOverrides(fromChatId: string, toChatId: string): void {
    const source = this.chatOverrides(fromChatId);
    if (!Object.keys(source.policies).length) return;
    this.database.prepare("INSERT OR REPLACE INTO chat_security_overrides VALUES (?, 1, ?)")
      .run(toChatId, JSON.stringify({ policies: source.policies }));
  }

  deleteChatOverrides(chatId: string): void {
    this.database.prepare("DELETE FROM chat_security_overrides WHERE chat_id = ?").run(chatId);
  }

  /** The policies that apply to a chat (or globally), built-ins first. */
  effectivePolicies(chatId?: string): ResolvedToolPolicy[] {
    return resolvePolicies(this.snapshot(), chatId ? this.chatOverrides(chatId).policies : {});
  }

  /**
   * Synchronous re-check (steps 1–4): throws when a deny or allow-list rule refuses the call. Ask
   * and judge rules were already handled when the call was invoked.
   */
  assertAllowed(tool: string, args: unknown, aliases: readonly string[] = [], chatId?: string): void {
    const evaluation = evaluatePolicies(this.effectivePolicies(chatId), tool, args, aliases);
    const denial = evaluation.denies[0];
    if (denial) throw new Error(describeDenial(denial));
  }

  close(): void { this.database.close(); }
}

/** Resolve active IDs (after overrides) to evaluable policies. */
export function resolvePolicies(
  state: ToolPolicyState,
  overrides: Readonly<Record<string, boolean>> = {},
  ids: readonly string[] = effectiveActivePolicyIds(state, overrides),
): ResolvedToolPolicy[] {
  return ids.flatMap((id): ResolvedToolPolicy[] => {
    const builtIn = BUILT_IN_TOOL_POLICIES.find((policy) => policy.id === id);
    if (builtIn) return [{ id, name: builtIn.name, builtIn: true, rules: builtIn.rules }];
    const policy = state.policies.find((candidate) => candidate.id === id);
    return policy ? [{ id, name: policy.name, builtIn: false, rules: policy.rules }] : [];
  });
}

/** Add shipped policies whose markers are missing. Returns undefined when nothing changed. */
export function seedShippedPolicies(state: ToolPolicyState): ToolPolicyState | undefined {
  const next = structuredClone(state);
  let changed = false;
  if (!next.seeded.includes(BASH_SAFETY_SEED_MARKER)) {
    if (!next.activePolicyIds.includes("promi:bash-safety")) next.activePolicyIds.unshift("promi:bash-safety");
    next.seeded.push(BASH_SAFETY_SEED_MARKER);
    changed = true;
  }
  for (const starter of STARTER_TOOL_POLICIES) {
    if (next.seeded.includes(starter.marker) || (starter.origin === DECISION_ORIGIN &&
      (next.seeded.includes(LEGACY_DECISION_MARKER) || next.policies.some(policy => policy.origin === LEGACY_DECISION_ORIGIN)))) continue;
    const policy = structuredClone(starter.policy);
    for (let suffix = 2; next.policies.some((candidate) => candidate.id === policy.id); suffix++) {
      policy.id = `${starter.policy.id}-${suffix}`;
    }
    if (next.policies.some((candidate) => candidate.name.toLowerCase() === policy.name.toLowerCase())) {
      policy.name = `${starter.policy.name} (Promi)`;
    }
    if (next.policies.length < 100) {
      next.policies.push(policy);
      next.activePolicyIds.push(policy.id);
    }
    next.seeded.push(starter.marker);
    changed = true;
  }
  return changed ? next : undefined;
}

/** Restore a starter policy to Promi's version, keeping its ID and active state. */
export function resetStarterPolicy(state: ToolPolicyState, origin: string): ToolPolicyState {
  const starter = STARTER_TOOL_POLICIES.find((candidate) => candidate.origin === origin);
  if (!starter) throw new Error(`Unknown Promi policy ${origin}`);
  const existing = state.policies.find((policy) => policy.origin === origin || (origin === DECISION_ORIGIN && policy.origin === LEGACY_DECISION_ORIGIN));
  const next = structuredClone(state);
  if (existing) {
    next.policies = next.policies.map((policy) => policy.id === existing.id
      ? {
          ...structuredClone(starter.policy),
          id: existing.id,
          origin: existing.origin ?? origin,
          name: next.policies.some((candidate) => candidate.id !== existing.id &&
            candidate.name.toLowerCase() === starter.policy.name.toLowerCase()) ? existing.name : starter.policy.name,
        }
      : policy);
  } else {
    const policy = structuredClone(starter.policy);
    for (let suffix = 2; next.policies.some((candidate) => candidate.id === policy.id); suffix++) {
      policy.id = `${starter.policy.id}-${suffix}`;
    }
    next.policies.push(policy);
    next.activePolicyIds.push(policy.id);
  }
  return toolPolicyStateSchema.parse(next);
}
