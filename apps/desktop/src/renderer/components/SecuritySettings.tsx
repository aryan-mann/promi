import { motion } from "motion/react";
import { SettingsDisclosure, SettingsIconButton, SettingsInfo, SettingsRow, SettingsSection, SettingsSubpage, SettingsTextField } from "./SettingsSection.js";
import { Copy, Eye, Pencil, RotateCcw } from "lucide-react";
import { fetchChatSecurity, fetchSecurityClassifiers, testSecurity, updateChatSecurity, updateSecurityPolicies } from "@promi/client";
import {
  DEFAULT_JUDGE_SETTINGS,
  STARTER_TOOL_POLICIES,
  toolPolicyRuleKind,
  toolPolicyRulesSchema,
  type CoreStateEnvelope,
  type JudgeOverrides,
  type NamedToolPolicy,
  type SecuritySettingsState,
  type ToolPolicyDecision,
  type ToolPolicyRule,
  type ToolPolicyState,
} from "@promi/protocol";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Lock, MoreHorizontal, Plus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { PolicyRulesEditor } from "./policy-rules-editor/PolicyRulesEditor.js";
import { formatPolicyRules } from "./policy-rules-editor/policy-rules-language.js";
import { Button } from "./ui/button.js";
import { useSettingsDraft } from "./SettingsDraftGuard.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.js";
import { Switch } from "./ui/switch.js";
import { Textarea } from "./ui/textarea.js";

const selectSecurity = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) => envelope.state.security;

/** A policy as listed: built-in (read-only) or saved. */
interface PolicyRow {
  id: string;
  name: string;
  builtIn: boolean;
  description?: string;
  origin?: string;
  rules: readonly ToolPolicyRule[];
}

function useSavePolicies() {
  const connection = useCoreConnection();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (state: ToolPolicyState) => {
      if (!connection) throw new Error("Promi is not connected");
      return updateSecurityPolicies(connection, state);
    },
    // Keep revision-based controls disabled until they have the newly saved revision.
    onSuccess: () => queries.invalidateQueries({ queryKey: settingsStateOptions(connection).queryKey }),
  });
}

function ruleKindSummary(rules: readonly ToolPolicyRule[]): string {
  const counts = { logic: 0, pattern: 0, judge: 0 };
  for (const rule of rules) counts[toolPolicyRuleKind(rule)]++;
  return (["pattern", "logic", "judge"] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => `${counts[kind]} ${kind}`)
    .join(" · ");
}

function rowsOf(security: SecuritySettingsState): PolicyRow[] {
  return [
    ...security.builtIns.map((policy) => ({ ...policy, builtIn: true })),
    ...security.policies.policies.map((policy) => ({ ...policy, builtIn: false })),
  ];
}

/** A copy with a fresh ID and a name that doesn't clash. */
function duplicate(state: SecuritySettingsState, row: PolicyRow): NamedToolPolicy {
  const names = new Set(rowsOf(state).map((policy) => policy.name.toLowerCase()));
  let name = `${row.name} (copy)`;
  for (let index = 2; names.has(name.toLowerCase()); index++) name = `${row.name} (copy ${index})`;
  return { id: crypto.randomUUID(), name: name.slice(0, 120), rules: structuredClone([...row.rules]) };
}

export function SecurityPolicySettings() {
  const connection = useCoreConnection();
  const query = useQuery({ ...settingsStateOptions(connection), select: selectSecurity });
  const save = useSavePolicies();
  const [editing, setEditing] = useState<{ policy: PolicyRow | NamedToolPolicy; readOnly: boolean }>();
  const [deleting, setDeleting] = useState<string>();

  if (query.error) {
    return (
      <div>
        <p role="alert">Couldn't load security policies. {query.error.message}</p>
        <Button variant="outline" disabled={!connection} onClick={() => void query.refetch()}>Try again</Button>
      </div>
    );
  }
  if (!query.data) return <p>Loading security policies…</p>;
  const security = query.data;
  const state = security.policies;
  if (editing) {
    return (
      <SettingsSubpage title={editing.policy.name || "New policy"} onBack={() => setEditing(undefined)}>
        <PolicyEditor
          key={`${editing.policy.id}:${editing.readOnly}`}
          security={security}
          policy={editing.policy}
          readOnly={editing.readOnly}
          onDuplicate={(row) => setEditing({ policy: duplicate(security, row), readOnly: false })}
          onClose={() => setEditing(undefined)}
        />
      </SettingsSubpage>
    );
  }
  const setActive = (id: string, active: boolean) => save.mutate({
    ...state,
    activePolicyIds: active ? [...state.activePolicyIds, id] : state.activePolicyIds.filter((candidate) => candidate !== id),
  });
  const reset = (row: PolicyRow) => {
    const starter = STARTER_TOOL_POLICIES.find((candidate) => candidate.origin === row.origin);
    if (!starter) return;
    const nameTaken = state.policies.some((policy) => policy.id !== row.id &&
      policy.name.toLowerCase() === starter.policy.name.toLowerCase());
    save.mutate({
      ...state,
      policies: state.policies.map((policy) => policy.id === row.id
        ? { ...structuredClone(starter.policy), id: row.id, name: nameTaken ? policy.name : starter.policy.name }
        : policy),
    });
  };

  const newPolicy = () => setEditing({ policy: { id: crypto.randomUUID(), name: "", rules: [] }, readOnly: false });

  return (
    <section className="settings-section" aria-labelledby="security-policies-title" data-semantic-id="security-policies">
      <header className="settings-section-head security-section-head">
        <div>
          <h3 id="security-policies-title">Tool policies<SettingsInfo title="Tool policies">Checked before every tool call. All policies that are on apply, and the strictest answer wins.</SettingsInfo></h3>
          <p>{state.activePolicyIds.length} of {rowsOf(security).length} on</p>
        </div>
        <SettingsIconButton label="New policy" icon={Plus} disabled={save.isPending} onClick={newPolicy} />
      </header>
      <div className="settings-group">
        {rowsOf(security).map((row) => {
          const active = state.activePolicyIds.includes(row.id);
          return (
            <SettingsRow key={row.id} semanticId="security-policy"
              title={<span className="security-policy-title">{row.builtIn ? <Lock aria-label="Read-only" /> : null}{row.name}
                {row.builtIn ? <span className="security-chip">Built in</span> : row.origin ? <span className="security-chip">Starter</span> : null}</span>}
              description={`${row.rules.length === 1 ? "1 rule" : `${row.rules.length} rules`}${row.rules.length ? ` · ${ruleKindSummary(row.rules)}` : ""}`}
              info={row.description || "A set of rules checked before each tool call."}
              control={
              <div className="security-policy-actions">
                <Switch
                  checked={active}
                  disabled={save.isPending}
                  aria-label={`${active ? "Turn off" : "Turn on"} ${row.name}`}
                  onCheckedChange={(checked) => setActive(row.id, checked)}
                />
                {deleting === row.id ? (
                  <>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={save.isPending}
                      onClick={() => save.mutate({
                        ...state,
                        policies: state.policies.filter((candidate) => candidate.id !== row.id),
                        activePolicyIds: state.activePolicyIds.filter((candidate) => candidate !== row.id),
                      }, { onSuccess: () => setDeleting(undefined) })}
                    >
                      Delete
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeleting(undefined)}>Cancel</Button>
                  </>
                ) : (
                  <>
                    <SettingsIconButton label={row.builtIn ? "View" : "Edit"} icon={row.builtIn ? Eye : Pencil}
                      disabled={save.isPending} onClick={() => setEditing({ policy: row, readOnly: row.builtIn })} />
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={<Button type="button" variant="ghost" size="icon-sm" />}
                        disabled={save.isPending}
                        title={`More for ${row.name}`}
                        aria-label={`More for ${row.name}`}
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setEditing({ policy: duplicate(security, row), readOnly: false })}>
                          Duplicate
                        </DropdownMenuItem>
                        {row.origin ? (
                          <DropdownMenuItem onClick={() => reset(row)}>Reset to Promi's version</DropdownMenuItem>
                        ) : null}
                        {!row.builtIn ? (
                          <DropdownMenuItem variant="destructive" onClick={() => setDeleting(row.id)}>Delete…</DropdownMenuItem>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                )}
              </div>} />
          );
        })}
      </div>
      {save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null}
    </section>
  );
}

const example = JSON.stringify([
  {
    id: "pr-comments",
    tools: ["bash"],
    judge: { text: "Posting comments or reviews on pull requests or issues.", alwaysConfirm: true },
  },
  {
    id: "email-domain",
    tools: ["send_email"],
    effect: "deny",
    when: { "!": { regex: [{ var: "args.to" }, "@example\\.com$"] } },
  },
  {
    id: "confirm-deploys",
    tools: ["bash"],
    effect: "ask",
    when: { regex: [{ var: "command" }, "\\bkubectl\\s+apply\\b"] },
  },
], null, 2);

function PolicyEditor({ security, policy, readOnly, onDuplicate, onClose }: {
  security: SecuritySettingsState;
  policy: PolicyRow | NamedToolPolicy;
  readOnly: boolean;
  onDuplicate(row: PolicyRow): void;
  onClose(): void;
}) {
  const base = security.policies;
  const [name, setName] = useState(policy.name);
  const [rulesText, setRulesText] = useState(formatPolicyRules(policy.rules));
  useSettingsDraft(!readOnly && (name !== policy.name || rulesText !== formatPolicyRules(policy.rules)));
  const [parseError, setParseError] = useState<string>();
  const save = useSavePolicies();
  const existing = base.policies.some((candidate) => candidate.id === policy.id);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (readOnly) return;
    try {
      const rules = toolPolicyRulesSchema.parse(JSON.parse(rulesText));
      const saved = base.policies.find((candidate) => candidate.id === policy.id);
      const updated: NamedToolPolicy = { ...(saved?.origin ? { origin: saved.origin } : {}), id: policy.id, name, rules };
      const policies = existing
        ? base.policies.map((candidate) => candidate.id === policy.id ? updated : candidate)
        : [...base.policies, updated];
      const activePolicyIds = existing ? base.activePolicyIds : [...base.activePolicyIds, policy.id];
      setParseError(undefined);
      save.mutate({ ...base, policies, activePolicyIds }, { onSuccess: onClose });
    } catch {
      setParseError("Fix the marked problems in the rules before saving.");
    }
  };

  return (
    <form className="security-policy-editor" onSubmit={submit} data-semantic-id="security-policy-editor">
      {readOnly ? (
        <SettingsSection>
          <SettingsRow title="Built into Promi" description="Read-only. Duplicate it to make your own version."
            info="Built-in policies can't be edited. You can turn this one off from the policy list, or duplicate it and change the copy."
            control={<SettingsIconButton label="Duplicate" icon={Copy} onClick={() => onDuplicate({ ...policy, builtIn: false } as PolicyRow)} />} />
        </SettingsSection>
      ) : (
        <SettingsSection>
          <SettingsRow title="Name" htmlFor="security-policy-name"
            control={<Input id="security-policy-name" className="settings-field-input" value={name}
              onChange={(event) => setName(event.target.value)} maxLength={120} required disabled={save.isPending} />} />
        </SettingsSection>
      )}
      <SettingsSection title="Rules" info={<>Each rule lists tools by name (with * and ? wildcards). Deny stops the call, ask shows you a confirmation, and if a policy has allow rules for a tool, a call must match one. A judge rule describes in plain words what to look out for.</>}>
        <RuleSummary rulesText={rulesText} />
        <SettingsDisclosure title={readOnly ? "Rule source" : "Edit rules"} summary={readOnly ? "The exact rules as JSON" : "Type a quote or press Ctrl+Space for suggestions"} defaultOpen={!readOnly && !existing}>
          <div className="security-rules-source">
            <PolicyRulesEditor
              value={rulesText}
              onChange={(value) => {
                setRulesText(value);
                setParseError(undefined);
              }}
              readOnly={readOnly}
              disabled={save.isPending}
              labelledBy="security-policy-rules-label"
            />
            <span id="security-policy-rules-label" className="sr-only">Rules</span>
            {readOnly ? null : (
              <SettingsDisclosure title="Example" summary="Three rules: judge, deny and ask">
                <pre className="security-rules-example">{example}</pre>
              </SettingsDisclosure>
            )}
          </div>
        </SettingsDisclosure>
      </SettingsSection>
      <SettingsSection>
        <SettingsDisclosure title="Test a call" summary="Check these rules against a pretend call. Nothing runs.">
          <PolicyTest name={name || policy.name} rulesText={rulesText} policyId={policy.id} />
        </SettingsDisclosure>
      </SettingsSection>
      {parseError || save.error ? (
        <p role="alert" className="settings-result error">
          {parseError ?? save.error?.message}
          {save.error ? " Your draft is kept. If policies changed somewhere else, copy your rules, go back, and open the policy again." : ""}
        </p>
      ) : null}
      {readOnly ? null : (
        <footer className="security-editor-actions">
          <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" disabled={save.isPending || !name.trim()}>
            {save.isPending ? "Saving…" : existing ? "Save policy" : "Create policy"}
          </Button>
        </footer>
      )}
    </form>
  );
}

const EFFECT_LABEL = { allow: "Allow", ask: "Ask", deny: "Deny" } as const;

/** Readable rule rows from the current rules text; falls back quietly while the JSON is mid-edit. */
function RuleSummary({ rulesText }: { rulesText: string }) {
  let rules: ToolPolicyRule[] | undefined;
  try { rules = toolPolicyRulesSchema.parse(JSON.parse(rulesText)); } catch { rules = undefined; }
  if (!rules) return <p className="settings-card-empty">Fix the rules below to see them here.</p>;
  if (rules.length === 0) return <p className="settings-card-empty">No rules yet.</p>;
  return <>{rules.map((rule) => {
    const judge = "judge" in rule ? rule.judge : undefined;
    const effect = judge ? "Judge" : "effect" in rule ? EFFECT_LABEL[rule.effect] : "Rule";
    return <SettingsRow key={rule.id} semanticId="security-policy-rule" title={humanRuleName(rule.id)}
      description={rule.description ?? judge?.text ?? `Applies to ${rule.tools.join(", ")}`}
      info={<>
        <p>Applies to: <code>{rule.tools.join(", ")}</code></p>
        {judge ? <p>The judge looks for: {judge.text}{judge.alwaysConfirm ? " (always asks you)" : ""}</p> : null}
        {rule.description && judge ? null : rule.description ? <p>{rule.description}</p> : null}
        {"when" in rule && rule.when ? <p>Has a condition; see the rule source for the exact match.</p> : null}
      </>}
      control={<span className="security-effect-badge" data-effect={effect.toLowerCase()}>{effect}</span>} />;
  })}</>;
}

function humanRuleName(id: string): string {
  const words = id.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

const VERDICT_LABEL = { allow: "Allowed", ask: "Asks you first", deny: "Denied" } as const;

function PolicyTest({ name, rulesText, policyId }: { name: string; rulesText: string; policyId: string }) {
  const connection = useCoreConnection();
  const [tool, setTool] = useState("bash");
  const [argsText, setArgsText] = useState('{"command":"gh pr comment 12 --body \\"Looks good\\""}');
  const [userText, setUserText] = useState("");
  const [initialArgs] = useState(argsText);
  useSettingsDraft(tool !== "bash" || argsText !== initialArgs || userText !== "");
  const test = useMutation({
    mutationFn: async (input: { rulesText: string; tool: string; argsText: string; userText: string }) => {
      if (!connection) throw new Error("Promi is not connected");
      const userMessages = input.userText.split("\n").map((line) => line.trim()).filter(Boolean);
      return testSecurity(connection, {
        policy: { id: policyId, name: name.trim() || "Draft", rules: JSON.parse(input.rulesText) },
        tool: input.tool,
        args: JSON.parse(input.argsText),
        ...(userMessages.length ? { userMessages } : {}),
      });
    },
  });
  const current = test.variables?.rulesText === rulesText && test.variables.tool === tool &&
    test.variables.argsText === argsText && test.variables.userText === userText;

  return (
    <section aria-label="Test a call" data-semantic-id="security-policy-test">
      <div>
        <div className="settings-row">
          <div><Label htmlFor="security-test-tool">Tool</Label></div>
          <Input id="security-test-tool" className="security-name-input" value={tool} onChange={(event) => setTool(event.target.value)} />
        </div>
        <div className="settings-row settings-row-stack">
          <Label htmlFor="security-test-args">Inputs (JSON)</Label>
          <Textarea
            id="security-test-args"
            className="font-mono text-xs"
            value={argsText}
            onChange={(event) => setArgsText(event.target.value)}
            spellCheck={false}
          />
        </div>
        <div className="settings-row settings-row-stack">
          <div>
            <Label htmlFor="security-test-user">Pretend you said</Label>
            <p>Optional. One message per line.</p>
          </div>
          <Textarea
            id="security-test-user"
            value={userText}
            onChange={(event) => setUserText(event.target.value)}
            placeholder="Please leave a comment on PR 12"
          />
          <div className="security-test-run">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={test.isPending || !connection}
              onClick={() => test.mutate({ rulesText, tool, argsText, userText })}
            >
              {test.isPending ? "Testing…" : "Test"}
            </Button>
          </div>
          {current && test.data ? <TestResult decision={test.data} /> : null}
          {current && test.error ? <p role="alert" className="settings-result error">{test.error.message}</p> : null}
        </div>
      </div>
    </section>
  );
}

function TestResult({ decision }: { decision: ToolPolicyDecision }) {
  return (
    <div className="security-result w-full" role="status" data-verdict={decision.verdict}>
      <strong>
        {VERDICT_LABEL[decision.verdict]}
        {decision.judgeMs !== undefined ? <span className="text-muted-foreground"> · Judge took {decision.judgeMs} ms</span> : null}
      </strong>
      {decision.judgeSkipped ? <p>Judge rules were skipped, not checked.</p> : null}
      {decision.outcomes.length ? (
        <ul>
          {decision.outcomes.map((outcome) => (
            <li key={`${outcome.policyId}:${outcome.ruleId}`}>
              <span>{outcome.ruleId} <span className="text-muted-foreground">({outcome.kind})</span></span>
              <span data-verdict={outcome.verdict}>
                {outcome.skipped ? "Not checked" : VERDICT_LABEL[outcome.verdict]}{outcome.detail ? ` — ${outcome.detail}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : <p>No rule applies to this call.</p>}
    </div>
  );
}

/** Settings → Security → Configuration: the judge model and its limits. */
export function SecurityJudgeSettings() {
  const connection = useCoreConnection();
  const query = useQuery({ ...settingsStateOptions(connection), select: selectSecurity });
  if (query.error) return <p role="alert">Couldn't load security settings. {query.error.message}</p>;
  if (!query.data) return <p>Loading security settings…</p>;
  return <JudgeSettings key={JSON.stringify(query.data.judge)} security={query.data} />;
}

const INACTIVE_JUDGE = "__inactive__";

function JudgeSettings({ security }: { security: SecuritySettingsState }) {
  const connection = useCoreConnection();
  const save = useSavePolicies();
  const judge = security.judge;
  const classifiers = useQuery({
    queryKey: ["core", connection?.httpOrigin ?? "pending", "security-classifiers"] as const,
    queryFn: connection ? () => fetchSecurityClassifiers(connection) : skipToken,
    staleTime: 30_000,
  });
  const known = classifiers.data ?? [];
  const missing = classifiers.isSuccess && Boolean(judge.model) && !known.includes(judge.model);
  // A saved unavailable selection remains visible but cannot be newly chosen. Never suggest or
  // automatically select a replacement, and never list arbitrary chat models as classifiers.
  const models = [...new Set([...known, ...(judge.model ? [judge.model] : [])])];
  const store = (next: { model?: string; threshold?: number; timeoutMs?: number }) => {
    const value = { model: judge.model, threshold: judge.threshold, timeoutMs: judge.timeoutMs, ...next };
    const overrides: JudgeOverrides = {};
    if (value.model.trim() !== DEFAULT_JUDGE_SETTINGS.model) overrides.model = value.model.trim();
    if (value.threshold !== DEFAULT_JUDGE_SETTINGS.threshold) overrides.threshold = value.threshold;
    if (value.timeoutMs !== DEFAULT_JUDGE_SETTINGS.timeoutMs) overrides.timeoutMs = value.timeoutMs;
    return save.mutateAsync({ ...security.policies, judge: overrides });
  };
  const state = !judge.model ? "Off · matching judge rules ask you"
    : missing ? `${judge.model} is unavailable · asking you instead`
    : classifiers.error ? "Couldn't check availability"
    : classifiers.isPending ? "Checking availability…"
    : "Active";

  return (
    <div data-semantic-id="security-judge-settings">
      <SettingsRow title="Judge model"
        info={<>
          <p>The classifier that checks plain-language judge rules. It sees the tool, its inputs, the folder and your last three messages, never the assistant's replies or tool results.</p>
          <p>Only supported, signed-in classifiers you have allowed can be chosen. Without one, matching judge rules ask you and unattended calls are denied. Other policies and the sandbox still apply.</p>
        </>}
        status={<>
          <span role="status">{state}</span>
          {save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null}
        </>}
        control={<Select value={judge.model || INACTIVE_JUDGE} onValueChange={(value) => {
          if (typeof value === "string") void store({ model: value === INACTIVE_JUDGE ? "" : value }).catch(() => undefined);
        }}>
          <SelectTrigger className="settings-value-select-wide" aria-label="Judge model" disabled={save.isPending}>
            <SelectValue>{judge.model || "None"}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value={INACTIVE_JUDGE}>None (ask instead)</SelectItem>
            {models.map((entry) => <SelectItem key={entry} value={entry} disabled={!known.includes(entry)}>{entry}{known.includes(entry) ? "" : " (unavailable)"}</SelectItem>)}
          </SelectContent>
        </Select>} />
      <SettingsDisclosure title="Advanced" summary={`Threshold ${judge.threshold} · timeout ${judge.timeoutMs} ms`}>
        <SettingsRow title="Deny threshold" description="Below this, a deny asks you instead."
          info="A number from 0 to 1. When the judge's confidence in a deny is below this, you're asked instead of the call being blocked."
          control={<SettingsTextField key={`t${judge.threshold}`} value={String(judge.threshold)} label="Deny threshold" required
            disabled={save.isPending} onSave={(value) => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 1 ? store({ threshold: n }) : undefined; }} />} />
        <SettingsRow title="Timeout" description="Milliseconds before asking you instead."
          info="From 250 to 30000 ms. If the judge times out or fails temporarily, you're asked."
          control={<SettingsTextField key={`m${judge.timeoutMs}`} value={String(judge.timeoutMs)} label="Judge timeout in milliseconds" required
            disabled={save.isPending} onSave={(value) => { const n = Number(value); return Number.isInteger(n) && n >= 250 && n <= 30_000 ? store({ timeoutMs: n }) : undefined; }} />} />
        <SettingsRow title="Reset" description="No classifier and default limits."
          control={<SettingsIconButton label="Reset to defaults" icon={RotateCcw}
            disabled={save.isPending || !Object.keys(security.policies.judge).length}
            onClick={() => { void save.mutateAsync({ ...security.policies, judge: {} }).catch(() => undefined); }} />} />
      </SettingsDisclosure>
    </div>
  );
}

/** Chat details: follow the global setting, or turn a policy on or off for this chat only. */
export function ChatSecuritySection({ chatId }: { chatId: string }) {
  const connection = useCoreConnection();
  const queries = useQueryClient();
  const security = useQuery({ ...settingsStateOptions(connection), select: selectSecurity });
  const key = ["core", connection?.httpOrigin ?? "pending", "chat-security", chatId] as const;
  const overrides = useQuery({
    queryKey: key,
    queryFn: () => {
      if (!connection) throw new Error("Promi is not connected");
      return fetchChatSecurity(connection, chatId);
    },
    enabled: Boolean(connection),
    staleTime: 0,
  });
  const save = useMutation({
    mutationFn: (policies: Record<string, boolean>) => {
      if (!connection || !overrides.data) throw new Error("Promi is not connected");
      return updateChatSecurity(connection, chatId, { revision: overrides.data.revision, policies });
    },
    onSuccess: (saved) => queries.setQueryData(key, saved),
    onError: () => void queries.invalidateQueries({ queryKey: key }),
  });
  if (!security.data || !overrides.data) {
    return overrides.error ? <p className="plugin-error">{overrides.error.message}</p> : null;
  }
  const state = security.data.policies;
  const current = overrides.data.policies;
  return (
    <section className="chat-info-security" aria-labelledby="chat-info-security-title" data-semantic-id="chat-security">
      <h3 id="chat-info-security-title">Security in this chat<SettingsInfo title="Security in this chat">Turn a policy on or off for this chat only. Other chats keep the global setting.</SettingsInfo></h3>
      <ul>
        {rowsOf(security.data).map((row) => {
          const globallyOn = state.activePolicyIds.includes(row.id);
          const value = current[row.id] === undefined ? "inherit" : current[row.id] ? "on" : "off";
          return (
            <li key={row.id}>
              <span>{row.name}</span>
              <Select
                value={value}
                disabled={save.isPending}
                onValueChange={(choice) => {
                  const next = { ...current };
                  if (choice === "inherit") delete next[row.id];
                  else next[row.id] = choice === "on";
                  save.mutate(next);
                }}
              >
                <SelectTrigger size="sm" aria-label={`${row.name} in this chat`}>
                  <SelectValue>{value === "inherit" ? `Use global (${globallyOn ? "on" : "off"})` : value === "on" ? "On" : "Off"}</SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="inherit">Use global ({globallyOn ? "on" : "off"})</SelectItem>
                  <SelectItem value="on">On</SelectItem>
                  <SelectItem value="off">Off</SelectItem>
                </SelectContent>
              </Select>
            </li>
          );
        })}
      </ul>
      {save.error ? <p role="alert" className="plugin-error">{save.error.message}</p> : null}
    </section>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="security-field">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
