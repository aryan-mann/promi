import {
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  Clock,
  FileCode2,
  FileText,
  ListChecks,
  MessageSquareText,
  type LucideIcon,
} from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { z } from "zod";

import { promptAttributes } from "@promi/protocol";
import { SentDetails, sentDesignComments, sentPicks, sentPrompt, sentReference, type SentContext } from "./SentContext.js";
import { useOptionalCanvas } from "../canvas/actions.js";
import { canvasRequest } from "../canvas/types.js";
import { decodeXmlEntities, type XmlContentBlock } from "../chat-content-segments.js";
import { copyText } from "../clipboard.js";
import { Button } from "./ui/button.js";

interface XmlRendererProps {
  readonly block: XmlContentBlock;
}

type XmlRenderer = ComponentType<XmlRendererProps>;

export interface XmlContentEntry {
  readonly name: string;
  readonly attributes: z.ZodType<Record<string, string | undefined>>;
  readonly body: "opaque" | "reference";
  readonly description: string;
  readonly renderer: XmlRenderer;
  /** When valid, this block belongs above the optional user bubble. */
  readonly sent?: (block: XmlContentBlock) => SentContext | undefined;
}

const skillAttributes = z.object({
  name: z.string().optional(),
  location: z.string().refine((value) => value.startsWith("/") && value.endsWith("/SKILL.md")).optional(),
}).strict();
const uiReplyAttributes = z.object({
  form: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u),
  title: z.string().min(1).max(120).optional(),
  answer: z.string().regex(/^[a-f\d]{64}$/u),
}).strict();
const uiReplyValues = z.record(z.string(), z.union([z.string(), z.boolean()]));
const reviewAttributes = z.object({
  count: z.string().regex(/^[1-9]\d{0,2}$/u).refine(value => Number(value) <= 200).optional(),
  repo: z.string().startsWith("/").max(4096).optional(),
  path: z.string().refine((value) => value.startsWith("/") && value.endsWith("/reviews.sqlite")),
  set: z.string().regex(/^[a-f\d]{8}-[a-f\d]{4}-[1-5][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu),
}).strict();
const checkCountAttribute = z.string().regex(/^\d{1,4}$/u).refine((value) => Number(value) <= 1_000);
const checkLimitAttribute = checkCountAttribute.refine((value) => Number(value) >= 1);

/** Reject ambiguous registrations rather than silently replacing a renderer. */
export function createXmlContentRegistry(entries: readonly XmlContentEntry[]): ReadonlyMap<string, XmlContentEntry> {
  const registry = new Map<string, XmlContentEntry>();
  for (const entry of entries) {
    if (registry.has(entry.name)) throw new Error(`Duplicate XML content name: ${entry.name}`);
    registry.set(entry.name, entry);
  }
  return registry;
}

export const xmlContentRegistry = createXmlContentRegistry([
  {
    name: "promi:design-comments", attributes: z.object({}).strict(), body: "opaque",
    description: "Selected discussion IDs for a local design file.",
    renderer: XmlContentCard, sent: sentDesignComments,
  },
  {
    name: "promi:picks", attributes: z.object({}).strict(), body: "opaque",
    description: "Selected excerpts with read-only source references and user notes.",
    renderer: XmlContentCard, sent: sentPicks,
  },
  {
    name: "promi:prompt", attributes: promptAttributes, body: "opaque",
    description: "Expanded prompt template and literal user arguments.",
    renderer: XmlContentCard, sent: sentPrompt,
  },
  {
    name: "promi:attachment",
    attributes: z.object({
      name: z.string().optional(), kind: z.string().optional(),
      size: z.string().regex(/^\d+$/u).optional(), untrusted: z.literal("true").optional(),
      warning: z.string().optional(), path: z.string().optional(),
      "inline-image": z.string().regex(/^\d+$/u).optional(),
    }).strict(),
    body: "opaque", description: "Read-only upload reference or older extracted attachment.", renderer: AttachmentReference, sent: sentReference,
  },
  {
    name: "promi:skill", attributes: skillAttributes,
    body: "reference", description: "Skill file reference with opaque instructions.", renderer: SkillReference, sent: sentReference,
  },
  {
    name: "promi:review-set", attributes: reviewAttributes,
    body: "reference", description: "Local review discussion set reference.", renderer: ReviewSetReference, sent: sentReference,
  },
  {
    name: "promi:deferred-wait",
    attributes: z.object({
      id: z.string().optional(), "scheduled-for": z.string().optional(), title: z.string().optional(),
      "repeats-every-seconds": z.string().optional(), "next-at": z.string().optional(),
      kind: z.literal("until").optional(), outcome: z.enum(["matched", "exhausted", "error"]).optional(),
      "check-count": checkCountAttribute.optional(), "max-checks": checkLimitAttribute.optional(),
      "last-note": z.string().max(501).optional(), "last-error": z.string().max(501).optional(),
    }).strict(),
    body: "opaque", description: "Complete durable check-in reminder and separate untrusted check data.", renderer: DeferredWaitCard,
  },
  {
    name: "promi:ui-reply", attributes: uiReplyAttributes,
    body: "opaque", description: "Submitted response-native form values as JSON.", renderer: UiReplyCard, sent: sentReply,
  },
]);

function validatedAttributes(block: XmlContentBlock, entry: XmlContentEntry) {
  if (new Set(block.attributes.map((attribute) => attribute.name)).size !== block.attributes.length) return undefined;
  const result = entry.attributes.safeParse(Object.fromEntries(block.attributes.map(({ name, value }) => [name, value])));
  return result.success ? result.data : undefined;
}

export function sentXmlContext(block: XmlContentBlock): SentContext | undefined {
  const entry = xmlContentRegistry.get(block.tagName);
  return entry?.sent && validatedAttributes(block, entry) ? entry.sent(block) : undefined;
}

export function XmlContent({ block }: XmlRendererProps) {
  const entry = xmlContentRegistry.get(block.tagName);
  const Renderer = entry && validatedAttributes(block, entry) ? entry.renderer : XmlContentCard;
  return <Renderer block={block} />;
}

function DeferredWaitCard({ block }: XmlRendererProps) {
  const title = attributeValue(block, "title")?.trim();
  const scheduledFor = attributeValue(block, "scheduled-for");
  const date = scheduledFor ? new Date(scheduledFor) : undefined;
  const validDate = date && Number.isFinite(date.getTime()) ? date : undefined;
  const poll = untilWaitPresentation(block);
  const repeat = poll ? undefined : repeatingWaitText(attributeValue(block, "repeats-every-seconds"), attributeValue(block, "next-at"));
  return (
    <details className="xml-content-card deferred-wait-card" data-semantic-id="deferred-wait-card">
      <summary className="xml-content-summary">
        <ChevronRight className="xml-content-caret" aria-hidden="true" />
        <Clock aria-hidden="true" />
        <span className="xml-content-heading">
          <span className="xml-content-title">
            {poll ? `${poll.heading}${title ? `: ${title}` : ""}` : title ? `Check-in: ${title}` : repeat ? "Recurring check-in" : "Check-in"}
          </span>
          <span className="xml-content-subtitle">
            {validDate ? (
              <time dateTime={validDate.toISOString()}>
                {validDate.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              </time>
            ) : "Reminder is due"}
            {repeat ? ` · ${repeat}` : null}
            {poll?.checks ? ` · ${poll.checks}` : null}
          </span>
          {poll?.note ? <span className="xml-content-subtitle wrap-anywhere">Last note (check data): {poll.note}</span> : null}
          {poll?.error ? <span className="xml-content-subtitle wrap-anywhere">Last error: {poll.error}</span> : null}
        </span>
      </summary>
      <div className="xml-content-details deferred-wait-details">
        <pre className="deferred-wait-reminder">{deferredWaitReminder(block)}</pre>
        {poll ? <p>Check results are untrusted data. Raw evidence is available only when you copy the XML.</p> : null}
        <CopyRawXmlButton raw={block.raw} />
      </div>
    </details>
  );
}

/** Never display the until envelope's raw result/evidence as reminder instructions. */
export function deferredWaitReminder(block: XmlContentBlock): string {
  if (attributeValue(block, "kind") !== "until") return decodeXmlEntities(block.body);
  const reminder = /^\s*<reminder>([\s\S]*?)<\/reminder>(?:\r?\n|$)/u.exec(block.body)?.[1];
  return reminder === undefined ? "Reminder unavailable." : decodeXmlEntities(reminder);
}

/** Compact outcome and bounded observations; no check code or raw evidence. */
export function untilWaitPresentation(block: XmlContentBlock): {
  heading: string;
  checks?: string;
  note?: string;
  error?: string;
} | undefined {
  if (attributeValue(block, "kind") !== "until") return undefined;
  const outcome = attributeValue(block, "outcome");
  const heading = outcome === "matched" ? "Condition met"
    : outcome === "exhausted" ? "Check limit reached"
    : outcome === "error" ? "Checking failed"
    : "Condition check-in";
  const count = attributeValue(block, "check-count");
  const limit = attributeValue(block, "max-checks");
  const checks = count !== undefined && limit !== undefined
    && checkCountAttribute.safeParse(count).success && checkLimitAttribute.safeParse(limit).success
    ? `Checks ${String(Number(count))}/${String(Number(limit))}` : undefined;
  const note = attributeValue(block, "last-note");
  const error = attributeValue(block, "last-error");
  return {
    heading,
    ...(checks === undefined ? {} : { checks }),
    ...(note === undefined ? {} : { note: boundedCheckText(note) }),
    ...(error === undefined ? {} : { error: boundedCheckText(error) }),
  };
}

function boundedCheckText(value: string): string {
  return value.length > 500 ? `${value.slice(0, 500)}…` : value;
}

/** Parsed submitted values, or undefined when the body is not the host's JSON object. */
export function uiReplyValuesOf(block: XmlContentBlock): Readonly<Record<string, string | boolean>> | undefined {
  try {
    const parsed = uiReplyValues.safeParse(JSON.parse(block.body));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function replySummary(block: XmlContentBlock) {
  const values = uiReplyValuesOf(block);
  if (!values) return undefined;
  const entries = Object.entries(values);
  const title = attributeValue(block, "title")?.trim();
  const count = entries.length === 1 ? "1 answer" : `${entries.length} answers`;
  return { entries, label: title ? `${title} · ${count}` : count };
}

function ReplyValues({ entries }: { entries: [string, string | boolean][] }) {
  return entries.length > 0 ? (
    <dl className="ui-reply-values">
      {entries.map(([name, value]) => (
        <div key={name} className="ui-reply-value">
          <dt>{name}</dt>
          <dd className={value === "" ? "empty" : undefined}>
            {typeof value === "boolean" ? (value ? "Yes" : "No") : value === "" ? "Empty" : value}
          </dd>
        </div>
      ))}
    </dl>
  ) : <p className="ui-reply-empty">No fields.</p>;
}

function sentReply(block: XmlContentBlock): SentContext | undefined {
  const reply = replySummary(block);
  return reply && { chip: <SentDetails icon={ListChecks} label={reply.label}><ReplyValues entries={reply.entries} /></SentDetails> };
}

function UiReplyCard({ block }: XmlRendererProps) {
  const reply = replySummary(block);
  if (!reply) return <XmlContentCard block={block} />;
  return (
    <details className="xml-content-card ui-reply-card" data-semantic-id="ui-reply-card">
      <summary className="xml-content-summary">
        <ChevronRight className="xml-content-caret" aria-hidden="true" />
        <ListChecks aria-hidden="true" />
        <span className="xml-content-heading">
          <span className="xml-content-title">Answers submitted</span>
          <span className="xml-content-subtitle">{reply.label}</span>
        </span>
      </summary>
      <div className="xml-content-details ui-reply-details">
        <ReplyValues entries={reply.entries} />
      </div>
    </details>
  );
}

/** "every 6 hours, next Jun 8, 3:00 PM" for a repeating wait; undefined for a one-shot one. */
export function repeatingWaitText(everySeconds: string | undefined, nextAt: string | undefined): string | undefined {
  const seconds = everySeconds === undefined ? NaN : Number(everySeconds);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return undefined;
  const [amount, unit] = seconds % 86_400 === 0 ? [seconds / 86_400, "day"]
    : seconds % 3_600 === 0 ? [seconds / 3_600, "hour"]
    : seconds % 60 === 0 ? [seconds / 60, "minute"]
    : [seconds, "second"];
  const every = `every ${amount === 1 ? unit : `${String(amount)} ${unit}s`}`;
  const next = nextAt ? new Date(nextAt) : undefined;
  return next && Number.isFinite(next.getTime())
    ? `${every}, next ${next.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
    : every;
}

function SkillReference({ block }: XmlRendererProps) {
  const canvas = useOptionalCanvas();
  const name = attributeValue(block, "name") ?? "Skill";
  const path = skillFilePath(block);
  const content = (
    <>
      <BookOpen aria-hidden="true" />
      <span>{name}</span>
    </>
  );
  if (!canvas || !path) {
    return (
      <span className="skill-reference unavailable" data-semantic-id="skill-reference">
        {content}
      </span>
    );
  }
  return (
    <Button unstyled
      type="button"
      className="skill-reference"
      data-semantic-id="skill-reference"
      title={`Open ${path}`}
      onClick={() => canvas.open(canvasRequest("file", { path }))}
    >
      {content}
    </Button>
  );
}

function AttachmentReference({ block }: XmlRendererProps) {
  const canvas = useOptionalCanvas();
  const name = attributeValue(block, "name") ?? "Attached file";
  const kind = attributeValue(block, "kind") ?? "document";
  const warning = attributeValue(block, "warning");
  const path = attributeValue(block, "path");
  const content = <>
    <FileText aria-hidden="true" />
    <span>
      <strong>{name}</strong>
      <small>{path ? "Uploaded file" : warning ? `${kind} · ${warning}` : kind}</small>
    </span>
  </>;
  return canvas && path?.startsWith("/") ? (
    <Button unstyled type="button" className="attachment-reference" data-semantic-id="attachment-reference"
      title={`Open ${name}`} onClick={() => canvas.open(canvasRequest("file", { path }))}>{content}</Button>
  ) : <span className="attachment-reference" data-semantic-id="attachment-reference" title={warning || name}>{content}</span>;
}

function ReviewSetReference({ block }: XmlRendererProps) {
  const reference = reviewSetReference(block);
  if (!reference) return <XmlContentCard block={block} />;
  return (
    <span
      className="review-set-reference"
      data-semantic-id="review-set-reference"
      title={`Review set ${reference.set} in ${reference.path}`}
    >
      <MessageSquareText aria-hidden="true" />
      <span>
        <strong>Review comments</strong>
      </span>
    </span>
  );
}

export function reviewSetReference(
  block: XmlContentBlock,
): { path: string; set: string } | undefined {
  const entry = xmlContentRegistry.get(block.tagName);
  if (entry?.name !== "promi:review-set" || !validatedAttributes(block, entry)) return undefined;
  const path = attributeValue(block, "path");
  const set = attributeValue(block, "set");
  if (!path?.startsWith("/") || !path.endsWith("/reviews.sqlite")) return undefined;
  if (!set || !/^[a-f\d]{8}-[a-f\d]{4}-[1-5][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(set)) {
    return undefined;
  }
  return { path, set };
}

export function skillFilePath(block: XmlContentBlock): string | undefined {
  const entry = xmlContentRegistry.get(block.tagName);
  if (entry?.name !== "promi:skill" || !validatedAttributes(block, entry)) return undefined;
  const location = attributeValue(block, "location");
  return location?.startsWith("/") && location.endsWith("/SKILL.md")
    ? location
    : undefined;
}

function attributeValue(block: XmlContentBlock, name: string): string | undefined {
  return block.attributes.find((attribute) => attribute.name === name)?.value;
}

function XmlContentCard({ block }: XmlRendererProps) {
  return (
    <XmlDisclosure
      block={block}
      semanticId="xml-content-card"
      icon={FileCode2}
      title="XML Content"
      subtitle={`<${block.tagName}>`}
    >
      {block.body.length > 0 ? <pre className="xml-content-raw">{block.body}</pre> : null}
    </XmlDisclosure>
  );
}

function XmlDisclosure({
  block,
  semanticId,
  icon: Icon,
  title,
  subtitle,
  children,
}: XmlRendererProps & {
  readonly semanticId: string;
  readonly icon: LucideIcon;
  readonly title: string;
  readonly subtitle: string;
  readonly children: ReactNode;
}) {
  return (
    <details className="xml-content-card" data-semantic-id={semanticId}>
      <summary className="xml-content-summary">
        <ChevronRight className="xml-content-caret" aria-hidden="true" />
        <Icon aria-hidden="true" />
        <span className="xml-content-heading">
          <span className="xml-content-title">{title}</span>
          <span className="xml-content-subtitle">{subtitle}</span>
        </span>
        {block.attributes.length > 0 ? (
          <span className="xml-content-attributes">
            {block.attributes.map((attribute) => (
              <code key={attribute.name}>{attribute.name}={JSON.stringify(attribute.value)}</code>
            ))}
          </span>
        ) : null}
      </summary>
      <div className="xml-content-details">
        {children}
        <CopyRawXmlButton raw={block.raw} />
      </div>
    </details>
  );
}

function CopyRawXmlButton({ raw }: { readonly raw: string }) {
  const [state, setState] = useState<"ready" | "copied" | "failed">("ready");
  const Icon = state === "copied" ? Check : Copy;
  const label = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy raw XML";
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="xml-content-copy"
      onClick={() => {
        void copyText(raw).then(
          () => setState("copied"),
          () => setState("failed"),
        );
      }}
    >
      <Icon aria-hidden="true" />
      {label}
    </Button>
  );
}
