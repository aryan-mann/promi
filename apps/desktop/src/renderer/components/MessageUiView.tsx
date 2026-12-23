import { createElement, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MESSAGE_UI_CLASSES, MESSAGE_UI_ELEMENTS, messageUiFields, validateMessageUiAnswer, type MessageUiDocument, type MessageUiElement, type MessageUiNode } from "@promi/protocol";
import { ChevronRight } from "lucide-react";
import { Button } from "./ui/button.js";
import { MessageUiHtml, MessageUiImage, MessageUiImages } from "./MessageUiMedia.js";

export interface MessageUiOrigin {
  readonly messageId: string;
  readonly streaming: boolean;
  /** Form ids in this message that already have a reply on this branch. */
  readonly answered?: readonly string[];
}
export type MessageUiValues = Readonly<Record<string, string | boolean>>;
type Submission = { kind: "idle" } | { kind: "pending" } | { kind: "error"; message: string } | { kind: "submitted" };
const approvedClasses = new Set(MESSAGE_UI_CLASSES);
const textContent = (nodes: readonly MessageUiNode[]): string => nodes.map((node) => node.kind === "text" ? node.text : textContent(node.children)).join("");
const hasSubmit = (nodes: readonly MessageUiNode[]): boolean => nodes.some((node) => node.kind === "element" && (node.name === "promi:submit" || hasSubmit(node.children)));

export function messageUiDraftValues(document: MessageUiDocument, draft: MessageUiValues): MessageUiValues {
  return Object.fromEntries(messageUiFields(document).map((field) => [field.name, Object.hasOwn(draft, field.name) && typeof draft[field.name] === typeof field.initialValue ? draft[field.name]! : field.initialValue]));
}

/** Render only the validated native AST. Nothing supplied by markup becomes a callback or URL. */
export function MessageUiView({ document, origin, canSubmit, submit }: {
  readonly document: MessageUiDocument;
  readonly origin?: MessageUiOrigin;
  readonly canSubmit: boolean;
  readonly submit: (values: MessageUiValues) => Promise<void>;
}) {
  const scope = useId();
  const [draft, setDraft] = useState<MessageUiValues>({});
  const [submission, setSubmission] = useState<Submission>({ kind: "idle" });
  // Core remembers replies across reloads and windows; answered forms start folded.
  const answered = origin?.answered?.includes(document.id) ?? false;
  const [open, setOpen] = useState(!answered);
  const wasAnswered = useRef(answered);
  useEffect(() => {
    if (answered && !wasAnswered.current) setOpen(false);
    wasAnswered.current = answered;
  }, [answered]);
  const sent = answered || submission.kind === "submitted";
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const fields = messageUiFields(document);
  const fieldByName = new Map(fields.map((field) => [field.name, field]));
  const values = messageUiDraftValues(document, draft);
  const editable = !!origin && canSubmit && !document.errors.length && !sent && submission.kind !== "pending";
  const enabled = editable && document.complete && !origin?.streaming;
  const localId = (value: string) => `${scope}-${value}`;
  const change = (name: string, value: string | boolean) => {
    if (editable) setDraft((previous) => ({ ...previous, [name]: value }));
  };
  async function send() {
    if (!enabled || busy.current) return;
    const errors = validateMessageUiAnswer(document, values);
    if (errors.length) { setSubmission({ kind: "error", message: errors.join("; ") }); return; }
    busy.current = true;
    setSubmission({ kind: "pending" });
    try {
      await submit(values);
      // A sent form folds to its heading; the drafts stay mounted for reopening.
      if (mounted.current) { setSubmission({ kind: "submitted" }); setOpen(false); }
    } catch (error) {
      if (mounted.current) setSubmission({ kind: "error", message: error instanceof Error ? error.message : "Could not send this reply." });
    } finally { busy.current = false; }
  }
  function renderNode(node: MessageUiNode): ReactNode {
    if (node.kind === "text") return node.text;
    const attrs = node.attributes;
    const className = (attrs.class ?? "").split(/\s+/u).filter((name) => approvedClasses.has(name)).join(" ");
    if (node.name === "promi:submit") return <Button key={node.key} type="button" size="lg" className={`message-ui-submit ${className}`} disabled={!enabled || attrs.disabled === "true"} onClick={() => { void send(); }}>{submission.kind === "pending" ? "Sending reply…" : sent ? "Reply sent" : attrs.label ?? "Send reply"}</Button>;
    // Host-loaded media; the parser already proved absolute local paths and bounds.
    if (node.name === "promi:html") return <MessageUiHtml key={node.key} node={node} />;
    if (node.name === "promi:images") return <MessageUiImages key={node.key} node={node} />;
    if (node.name === "promi:image") return <MessageUiImage key={node.key} node={node} />;
    if (!Object.hasOwn(MESSAGE_UI_ELEMENTS, node.name) || !node.name.startsWith("html:")) return null;
    const tag = node.name.slice("html:".length);
    const common = { className, title: attrs.title, id: attrs.id ? localId(attrs.id) : undefined, "aria-label": attrs["aria-label"] };
    if (tag === "input" || tag === "select" || tag === "textarea") {
      const field = fieldByName.get(attrs.name ?? "");
      if (!field) return null;
      const control = { ...common, id: common.id ?? localId(`field-${field.name}`), "aria-label": attrs["aria-label"] ?? field.name, disabled: !editable, required: field.required };
      const value = values[field.name];
      if (tag === "select") return <select key={node.key} {...control} value={String(value ?? "")} onChange={(event) => change(field.name, event.currentTarget.value)}>{node.children.filter((child): child is MessageUiElement => child.kind === "element").map((option) => <option key={option.key} value={option.attributes.value ?? textContent(option.children)} disabled={option.attributes.disabled === "true"}>{textContent(option.children)}</option>)}</select>;
      if (tag === "textarea") return <textarea key={node.key} {...control} value={String(value ?? "")} rows={Number(attrs.rows ?? 3)} maxLength={field.maxLength} placeholder={attrs.placeholder} onChange={(event) => change(field.name, event.currentTarget.value)} />;
      if (field.kind === "checkbox") return <input key={node.key} {...control} type="checkbox" checked={value === true} onChange={(event) => change(field.name, event.currentTarget.checked)} />;
      return <input key={node.key} {...control} type={field.kind === "number" ? "number" : "text"} value={String(value ?? "")} min={field.minimum} max={field.maximum} maxLength={field.maxLength} placeholder={attrs.placeholder} onChange={(event) => change(field.name, event.currentTarget.value)} />;
    }
    // The parser already proved element identity/nesting and bounds. Explicit mapping prevents raw
    // attribute spreading, host-global IDs, event props and resource/stylesheet injection.
    const props = {
      key: node.key, ...common,
      ...(tag === "label" ? { htmlFor: attrs.for ? localId(attrs.for) : undefined } : {}),
      ...(tag === "button" ? { type: "button", disabled: attrs.disabled === "true" } : {}),
      ...(tag === "details" ? { open: attrs.open === "true" } : {}),
      ...(tag === "th" || tag === "td" ? { colSpan: attrs.colspan ? Number(attrs.colspan) : undefined, rowSpan: attrs.rowspan ? Number(attrs.rowspan) : undefined } : {}),
    };
    return tag === "br" || tag === "hr" ? createElement(tag, props) : createElement(tag, props, ...node.children.map(renderNode));
  }
  if (document.errors.length) return <section className="message-ui"><p>This interface is invalid.</p><pre className="message-ui-source">{document.raw}</pre></section>;
  const statuses = <>
    {!document.complete ? <p className="message-ui-status">Waiting for the rest of this interface…</p> : null}
    {!origin && hasSubmit(document.nodes) ? <p className="message-ui-status">This view is read-only.</p> : null}
    {submission.kind === "error" ? <p role="alert" className="message-ui-status message-ui-error">{submission.message}</p> : null}
  </>;
  // Display-only layouts stay part of the surrounding prose.
  if (!fields.length && !hasSubmit(document.nodes)) return <section className="message-ui" aria-label="Message interface">{document.nodes.map(renderNode)}{statuses}</section>;
  // Forms are a collapsible card, headed by the model's optional plain-text title.
  const title = document.title ?? "Reply form";
  return <details className="message-ui message-ui-form" open={open} aria-busy={submission.kind === "pending"}
    onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="message-ui-form-summary">
      <ChevronRight className="message-ui-form-caret" aria-hidden="true" />
      <span className="message-ui-form-title">{title}</span>
      {sent ? <span className="message-ui-form-tag" role="status">Reply sent</span> : null}
    </summary>
    <div className="message-ui-form-body">
      {document.nodes.map(renderNode)}
      {statuses}
    </div>
  </details>;
}
