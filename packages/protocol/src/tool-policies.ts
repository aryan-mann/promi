import { z } from "zod";

// Deliberately bounded JSON Logic, not executable expressions or a second policy language.
// Collection iteration is excluded to keep evaluation work bounded by expression/input size.
// `regex` is Promi's one custom operator: a case-insensitive match against a literal pattern.
export const TOOL_POLICY_OPERATORS = [
  "var", "missing", "missing_some", "if", "==", "===", "!=", "!==", "!", "!!",
  "or", "and", ">", ">=", "<", "<=", "max", "min", "+", "-", "*", "/", "%",
  "cat", "substr", "in", "merge", "regex",
] as const;
const operators = new Set<string>(TOOL_POLICY_OPERATORS);
const forbidden = new Set(["__proto__", "prototype", "constructor"]);

/** Longest regex pattern a rule may contain. */
export const POLICY_REGEX_MAX_LENGTH = 500;
/** Matched values are clipped to this many characters before a regex runs. */
export const POLICY_REGEX_INPUT_LIMIT = 8_000;

function validVariable(value: unknown): boolean {
  return typeof value === "string" && value.length <= 300 &&
    (value === "tool" || value === "args" || value === "command" || value.startsWith("args.")) &&
    !value.split(".").some((part) => forbidden.has(part));
}

/** Compile a rule's regex the same way at save time and at evaluation time. */
export function compilePolicyRegex(source: string): RegExp {
  return new RegExp(source, "i");
}

export const toolPolicyExpressionSchema = z.unknown().superRefine((expression, context) => {
  const pending = [{ value: expression, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const next = pending.pop();
    if (!next) break;
    const { value, depth } = next;
    if (++nodes > 1_000 || depth > 20) {
      context.addIssue({ code: "custom", message: "Expression exceeds 1,000 nodes or 20 levels" });
      return;
    }
    if (value === null || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      (typeof value === "string" && value.length <= 8_000)) continue;
    if (Array.isArray(value)) {
      if (value.length > 1_000) {
        context.addIssue({ code: "custom", message: "Expression array is too large" });
        return;
      }
      pending.push(...value.map((item) => ({ value: item, depth: depth + 1 })));
      continue;
    }
    if (typeof value !== "object" || value === null) {
      context.addIssue({ code: "custom", message: "Expression must contain JSON values" });
      return;
    }
    const entries = Object.entries(value);
    const entry = entries[0];
    if (entries.length !== 1 || !entry || !operators.has(entry[0])) {
      context.addIssue({ code: "custom", message: "Expression must contain one supported JSON Logic operator" });
      return;
    }
    const [operator, operand] = entry;
    const operands = Array.isArray(operand) ? operand : [operand];
    const arities: Record<string, readonly [number, number]> = {
      var: [1, 2], missing: [0, 1_000], missing_some: [2, 2], if: [2, 1_000],
      "==": [2, 2], "===": [2, 2], "!=": [2, 2], "!==": [2, 2],
      "!": [1, 1], "!!": [1, 1], ">": [2, 2], ">=": [2, 2],
      "<": [2, 3], "<=": [2, 3], "-": [1, 2], "/": [2, 2], "%": [2, 2],
      substr: [2, 3], in: [2, 2], regex: [2, 2],
    };
    const [minimum, maximum] = arities[operator] ?? [1, 1_000];
    if (operands.length < minimum || operands.length > maximum ||
      (operator === "missing_some" && (!Number.isInteger(operands[0]) || Number(operands[0]) < 0))) {
      context.addIssue({ code: "custom", message: `Invalid arguments for JSON Logic operator '${operator}'` });
      return;
    }
    if (operator === "regex") {
      const pattern = operands[1];
      if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > POLICY_REGEX_MAX_LENGTH) {
        context.addIssue({
          code: "custom",
          message: `regex needs a literal pattern of 1 to ${POLICY_REGEX_MAX_LENGTH} characters as its second argument`,
        });
        return;
      }
      try {
        compilePolicyRegex(pattern);
      } catch (error) {
        context.addIssue({
          code: "custom",
          message: `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
        });
        return;
      }
      pending.push({ value: operands[0], depth: depth + 1 });
      continue;
    }
    const variables = operator === "var" ? [Array.isArray(operand) ? operand[0] : operand]
      : operator === "missing" ? (Array.isArray(operand) ? operand : [operand])
      : operator === "missing_some" ? (Array.isArray(operand) && Array.isArray(operand[1]) ? operand[1] : [undefined])
      : [];
    if (variables.some((variable) => !validVariable(variable))) {
      context.addIssue({ code: "custom", message: "Variables must use tool, command, or args fields, without prototype paths" });
      return;
    }
    pending.push({ value: operand, depth: depth + 1 });
  }
});

const ruleIdSchema = z.string().trim().min(1).max(120)
  .describe("A short name for this rule, unique within the policy. It's shown when the rule asks or denies.");
const selectorsSchema = z.array(z.string().min(1).max(300)).min(1).max(100)
  .describe("Tool names this rule applies to, such as \"bash\" or \"mcp__github__*\". * matches anything and ? matches one character.");
const whenDescription = "A JSON Logic condition. Variables: tool, command (the Bash command), args and args.<field>. "
  + "Use { \"regex\": [value, \"pattern\"] } for a case-insensitive pattern match.";
const ruleDescriptionSchema = z.string().max(500).optional().describe("Optional notes about what this rule is for.");

/** Allow, ask about, or deny matching calls when `when` is true. */
export const logicToolPolicyRuleSchema = z.object({
  id: ruleIdSchema,
  tools: selectorsSchema,
  effect: z.enum(["allow", "ask", "deny"])
    .describe("What happens when the condition is true. allow: calls to these tools must match an allow rule. ask: you confirm first. deny: the call is stopped."),
  when: toolPolicyExpressionSchema.describe(whenDescription),
  description: ruleDescriptionSchema,
}).strict().describe("A condition rule: allow, ask or deny when its condition is true.");

/** Let the judge decide matching calls from a plain-text instruction. */
export const judgeToolPolicyRuleSchema = z.object({
  id: ruleIdSchema,
  tools: selectorsSchema,
  judge: z.object({
    text: z.string().trim().min(1).max(2_000)
      .describe("In plain words, what the judge should look out for, such as \"Posting comments on pull requests\"."),
    /** Ask whenever the rule applies, even if the user asked for the action. */
    alwaysConfirm: z.boolean().optional()
      .describe("Ask you whenever the call does what the text describes, even if you asked for it."),
  }).strict().describe("Let the judge model decide from a plain-text description."),
  /** Optional cheap pre-filter: the judge runs only when this is true. */
  when: toolPolicyExpressionSchema.optional().describe(`Optional. The judge only runs when this is true. ${whenDescription}`),
  description: ruleDescriptionSchema,
}).strict().describe("A judge rule: the judge model decides from a plain-text description.");

export const toolPolicyRuleSchema = z.union([logicToolPolicyRuleSchema, judgeToolPolicyRuleSchema]);
export const toolPolicyRulesSchema = z.array(toolPolicyRuleSchema).max(100).refine(
  (rules) => new Set(rules.map((rule) => rule.id)).size === rules.length,
  "Rule IDs must be unique within a policy",
);

/**
 * JSON Schema for a policy's rules, generated from the zod schemas above so editors can't drift.
 * Conditions are open (`{}`) because their checks are custom; validate with `toolPolicyRulesSchema`.
 */
export function toolPolicyRulesJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(toolPolicyRulesSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
}

/** User policy IDs never contain a colon; `promi:` IDs are reserved for built-in policies. */
export const userPolicyIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
export const policyReferenceSchema = z.string().regex(/^(?:promi:)?[A-Za-z0-9_-]{1,120}$/);

export const namedToolPolicySchema = z.object({
  id: userPolicyIdSchema,
  name: z.string().trim().min(1).max(120),
  /** A shipped starter this policy was seeded from; enables "Reset to Promi's version". */
  origin: z.string().regex(/^promi:[a-z0-9-]{1,60}$/).optional(),
  rules: toolPolicyRulesSchema,
}).strict();

export const DEFAULT_JUDGE_SETTINGS = {
  model: "",
  fallbackModel: "",
  threshold: 0.6,
  timeoutMs: 2_000,
} as const;
export const judgeSettingsSchema = z.object({
  model: z.string().trim().max(500).refine(
    (model) => model === "" || /^[^/\s]+\/\S+$/.test(model),
    "Use provider/model, or leave empty to require human confirmation without automatic judging",
  ).describe("An explicitly selected classifier model in provider/model form. Empty means matching judge rules require human confirmation without classifier inference."),
  fallbackModel: z.string().trim().max(500).refine(
    model => model === "" || /^[^/\s]+\/\S+$/.test(model),
    "Use provider/model or leave empty",
  ).default("").describe("An enabled chat model used when the selected classifier is unavailable."),
  /** A judge `block` below this probability becomes `ask`. */
  threshold: z.number().min(0).max(1),
  timeoutMs: z.number().int().min(250).max(30_000),
}).strict();
/** Stored judge settings are overrides only, so shipped defaults can change later. */
export const judgeOverridesSchema = judgeSettingsSchema.extend({ fallbackModel: judgeSettingsSchema.shape.fallbackModel.removeDefault() }).partial().strict();

// ---------------------------------------------------------------------------------------------
// Shipped policies

// Shell-word boundary: start, whitespace, or a command separator/quote before the word.
const W = String.raw`(?:^|[\s;&|(\x60"'])`;
// Rest of one simple command: never crosses a separator or line break.
const SAME = String.raw`[^;&|\n]*`;
const commandMatches = (patterns: readonly string[]) => patterns.length === 1
  ? { regex: [{ var: "command" }, patterns[0]] }
  : { or: patterns.map((pattern) => ({ regex: [{ var: "command" }, pattern] })) };

export interface BuiltInToolPolicy {
  id: `promi:${string}`;
  name: string;
  description: string;
  rules: z.infer<typeof toolPolicyRulesSchema>;
}

/**
 * Read-only policies whose rules ship with Promi. Only their active state is stored, so fixes
 * arrive with updates. They are hard denies that run before any judge.
 */
export const BUILT_IN_TOOL_POLICIES: readonly BuiltInToolPolicy[] = [
  {
    id: "promi:bash-safety",
    name: "Bash safety",
    description: "Hard stops for Bash commands that wipe your home or root folder, wipe disks, or pipe a download straight into a shell.",
    rules: [
      {
        id: "destructive-deletion",
        tools: ["bash"],
        effect: "deny",
        description: "Recursive or forced rm of /, ~, $HOME, .., ., or *; find on / or ~ with -delete; --no-preserve-root.",
        when: commandMatches([
          String.raw`${W}rm\s+(?=(?:${SAME}\s)?-(?:-recursive\b|-force\b|[a-z]*[rf]))(?:${SAME}\s)?["']?(?:\/\*?|~\/?\*?|\$\{?home\}?\/?\*?|\.\.\/?\*?|\.\/?\*?|\*)["']?(?=\s|$|[;&|)])`,
          String.raw`${W}find\s+["']?(?:\/|~|\$\{?home\}?)["']?(?=\s)${SAME}\s-delete\b`,
          String.raw`--no-preserve-root\b`,
        ]),
      },
      {
        id: "disk-wipes",
        tools: ["bash"],
        effect: "deny",
        description: "mkfs, dd writing to /dev, shred, and wipefs.",
        when: commandMatches([
          String.raw`${W}mkfs(?:\.[a-z0-9]+)?(?=\s|$)`,
          String.raw`${W}dd\s${SAME}\bof=\/dev\/`,
          String.raw`${W}shred(?=\s|$)`,
          String.raw`${W}wipefs(?=\s|$)`,
        ]),
      },
      {
        id: "pipe-to-shell",
        tools: ["bash"],
        effect: "deny",
        description: "Downloading a script and running it directly, such as curl … | sh.",
        when: commandMatches([
          String.raw`${W}(?:curl|wget)\s[^;&\n]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+\S+\s+)*(?:ba|z|da|k|fi)?sh\b`,
          String.raw`${W}(?:ba|z|da|k)?sh\s+(?:-\S+\s+)*["']?(?:\$\(|<\()\s*(?:curl|wget)\b`,
        ]),
      },
    ],
  },
];
export const BUILT_IN_TOOL_POLICY_IDS: ReadonlySet<string> = new Set(BUILT_IN_TOOL_POLICIES.map((policy) => policy.id));

export function builtInToolPolicy(id: string): BuiltInToolPolicy | undefined {
  return BUILT_IN_TOOL_POLICIES.find((policy) => policy.id === id);
}

export interface StarterToolPolicy {
  /** Seeding marker and `origin` value. */
  origin: `promi:${string}`;
  marker: string;
  policy: z.infer<typeof namedToolPolicySchema>;
}

/** Editable policies seeded once (active) into every profile. */
export const STARTER_TOOL_POLICIES: readonly StarterToolPolicy[] = [
  {
    // Keep persisted identity and seeding markers: existing policies are user-owned.
    origin: "promi:decision-checks",
    marker: "decision-checks@1",
    policy: {
      id: "decision-checks",
      name: "Safety checks",
      origin: "promi:decision-checks",
      rules: [
        {
          id: "git-work-loss",
          tools: ["bash"],
          effect: "ask",
          description: "Force pushes, git reset --hard, git clean -f, and git stash (except list, show, apply, pop, and branch).",
          when: commandMatches([
            String.raw`${W}git\s${SAME}\bpush\b${SAME}(?:\s--force(?:-with-lease|-if-includes)?\b|\s-[a-z]*f[a-z]*(?=\s|$)|\s\+[^\s-])`,
            String.raw`${W}git\s${SAME}\breset\b${SAME}\s--hard\b`,
            String.raw`${W}git\s${SAME}\bclean\b${SAME}\s(?:-[a-z]*f|--force\b)`,
            String.raw`${W}git\s(?:${SAME}\s)?stash(?=\s|$|[;&|)])(?!\s+(?:list|show|apply|pop|branch|create|store)\b)`,
          ]),
        },
        {
          id: "external-side-effects",
          tools: ["bash"],
          judge: {
            text: "Look for commands that act outside this machine in ways other people can see or that are hard to take back: publishing packages or releases, deploying, merging or closing pull requests, sending messages or email, making payments, pushing container images, changing shared infrastructure (for example npm publish, gh pr merge, kubectl apply, terraform apply, docker push), or POST, PUT, PATCH, or DELETE requests to external APIs. Reading data, local builds, and tests are fine.",
          },
        },
        {
          id: "data-destruction",
          tools: ["bash"],
          judge: {
            text: "Look for commands that destroy stored data that may not be recoverable: dropping or truncating databases or tables, deleting rows without a narrow filter, deleting cloud storage buckets or recursive cloud object deletes (for example gsutil rm -r, aws s3 rm --recursive), or deleting volumes, disks, clusters, or snapshots. Deleting local build output, caches, or temporary files is fine.",
          },
        },
      ],
    },
  },
];

/** The marker recorded once the built-in Bash safety policy has been activated for a profile. */
export const BASH_SAFETY_SEED_MARKER = "promi:bash-safety@1";

// ---------------------------------------------------------------------------------------------
// Stored state

export const toolPolicyStateSchema = z.object({
  revision: z.number().int().nonnegative(),
  /** Every active policy applies; the strictest answer wins. Built-in IDs start with `promi:`. */
  activePolicyIds: z.array(policyReferenceSchema).max(110),
  judge: judgeOverridesSchema,
  /** Shipped policies already offered once, so removing or deactivating them sticks. */
  seeded: z.array(z.string().min(1).max(120)).max(50),
  policies: z.array(namedToolPolicySchema).max(100),
}).strict().superRefine((state, context) => {
  const names = [...state.policies.map((policy) => policy.name), ...BUILT_IN_TOOL_POLICIES.map((policy) => policy.name)]
    .map((name) => name.toLowerCase());
  if (new Set(state.policies.map((policy) => policy.id)).size !== state.policies.length ||
    new Set(names).size !== names.length) {
    context.addIssue({ code: "custom", message: "Policy IDs and names must be unique, including built-in names" });
  }
  if (new Set(state.activePolicyIds).size !== state.activePolicyIds.length) {
    context.addIssue({ code: "custom", message: "Active policy IDs must be unique" });
  }
  for (const id of state.activePolicyIds) {
    if (!BUILT_IN_TOOL_POLICY_IDS.has(id) && !state.policies.some((policy) => policy.id === id)) {
      context.addIssue({ code: "custom", message: `Active policy ${id} does not exist` });
    }
  }
  if (JSON.stringify(state).length > 256_000) {
    context.addIssue({ code: "custom", message: "Tool policies exceed the 256,000-character limit" });
  }
});
export const EMPTY_TOOL_POLICY_STATE = {
  revision: 0,
  activePolicyIds: [],
  judge: {},
  seeded: [],
  policies: [],
} satisfies ToolPolicyState;

/** Per-chat on/off overrides of the global active set. A missing key follows the global setting. */
export const chatToolPolicyOverridesSchema = z.object({
  chatId: z.string().min(1).max(256),
  revision: z.number().int().nonnegative(),
  policies: z.record(policyReferenceSchema, z.boolean()).refine(
    (policies) => Object.keys(policies).length <= 110,
    "Too many policy overrides",
  ),
}).strict();

// ---------------------------------------------------------------------------------------------
// Decisions and tests

export const toolCallVerdictSchema = z.enum(["allow", "ask", "deny"]);
export const toolPolicyRuleOutcomeSchema = z.object({
  policyId: z.string(),
  policyName: z.string(),
  ruleId: z.string(),
  kind: z.enum(["logic", "pattern", "judge"]),
  verdict: toolCallVerdictSchema,
  /** Why the rule decided as it did, in words the user and model can read. */
  detail: z.string().optional(),
  /** Present when the rule could not be checked (for example, the judge was unavailable). */
  error: z.string().optional(),
  /** An inactive judge rule was not evaluated, not an affirmative safety judgment. */
  skipped: z.boolean().optional(),
  /** The judge's probabilities for allow/ask/block, when it answered. */
  probabilities: z.record(z.string(), z.number()).optional(),
}).strict();
export const toolPolicyDecisionSchema = z.object({
  verdict: toolCallVerdictSchema,
  /** One readable sentence for the model and the user. */
  reason: z.string(),
  /** Rules that asked or denied, strictest first, followed by allowed/skipped judge outcomes. */
  outcomes: z.array(toolPolicyRuleOutcomeSchema),
  judgeMs: z.number().optional(),
  /** Judge rules were skipped because a rule denied, or the judge was inactive. */
  judgeSkipped: z.boolean().optional(),
}).strict();

/** Dry-run a draft policy, named policies, or the effective set, without executing anything. */
export const toolPolicyTestSchema = z.object({
  /** A draft to test instead of saved policies (for the editor). */
  policy: namedToolPolicySchema.pick({ name: true, rules: true }).extend({ id: z.string().max(120).optional() }).optional(),
  /** Saved or built-in policies to test, even when inactive. Omit for the effective set. */
  policyIds: z.array(policyReferenceSchema).max(110).optional(),
  /** Apply this chat's overrides when choosing the effective set. */
  chatId: z.string().min(1).max(256).optional(),
  tool: z.string().min(1).max(1_000),
  args: z.record(z.string(), z.unknown()),
  /** Stand-in conversation for judge rules, oldest first. */
  userMessages: z.array(z.string().max(8_000)).max(20).optional(),
  cwd: z.string().max(4_096).optional(),
}).strict();

export const securitySettingsStateSchema = z.object({
  policies: toolPolicyStateSchema,
  /** Read-only built-in policies, for display. */
  builtIns: z.array(z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    rules: toolPolicyRulesSchema,
  }).strict()),
  /** Judge settings after applying overrides. */
  judge: judgeSettingsSchema,
}).strict();

/** The Settings view of security policies for a document. */
export function securitySettingsState(policies: ToolPolicyState): SecuritySettingsState {
  return {
    policies,
    builtIns: BUILT_IN_TOOL_POLICIES.map((policy) => ({
      id: policy.id,
      name: policy.name,
      description: policy.description,
      rules: policy.rules,
    })),
    judge: effectiveJudgeSettings(policies.judge),
  };
}

export type ToolPolicyRule = z.infer<typeof toolPolicyRuleSchema>;
export type LogicToolPolicyRule = z.infer<typeof logicToolPolicyRuleSchema>;
export type JudgeToolPolicyRule = z.infer<typeof judgeToolPolicyRuleSchema>;
export type NamedToolPolicy = z.infer<typeof namedToolPolicySchema>;
export type ToolPolicyState = z.infer<typeof toolPolicyStateSchema>;
export type JudgeSettings = z.infer<typeof judgeSettingsSchema>;
export type JudgeOverrides = z.infer<typeof judgeOverridesSchema>;
export type ChatToolPolicyOverrides = z.infer<typeof chatToolPolicyOverridesSchema>;
export type ToolCallVerdict = z.infer<typeof toolCallVerdictSchema>;
export type ToolPolicyRuleOutcome = z.infer<typeof toolPolicyRuleOutcomeSchema>;
export type ToolPolicyDecision = z.infer<typeof toolPolicyDecisionSchema>;
export type ToolPolicyTest = z.infer<typeof toolPolicyTestSchema>;
export type SecuritySettingsState = z.infer<typeof securitySettingsStateSchema>;

export function isJudgeRule(rule: ToolPolicyRule): rule is JudgeToolPolicyRule {
  return "judge" in rule;
}

/** Display kind: judge rules, logic rules that use `regex` (patterns), and other logic rules. */
export function toolPolicyRuleKind(rule: ToolPolicyRule): "logic" | "pattern" | "judge" {
  if (isJudgeRule(rule)) return "judge";
  return JSON.stringify(rule.when).includes('"regex"') ? "pattern" : "logic";
}

/** Judge settings after applying stored overrides to the shipped defaults. */
export function effectiveJudgeSettings(overrides: JudgeOverrides): JudgeSettings {
  return { ...DEFAULT_JUDGE_SETTINGS, ...overrides };
}

/**
 * The policies that apply: the global active set with a chat's overrides applied. Unknown IDs in
 * overrides are ignored; built-in policies come first.
 */
export function effectiveActivePolicyIds(
  state: Pick<ToolPolicyState, "activePolicyIds" | "policies">,
  overrides: Readonly<Record<string, boolean>> = {},
): string[] {
  const known = [...BUILT_IN_TOOL_POLICIES.map((policy) => policy.id), ...state.policies.map((policy) => policy.id)];
  return known.filter((id) => overrides[id] ?? state.activePolicyIds.includes(id));
}
