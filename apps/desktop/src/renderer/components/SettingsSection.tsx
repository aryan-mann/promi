import { Tooltip } from "@base-ui/react/tooltip";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Info, type LucideIcon } from "lucide-react";
import { createContext, use } from "react";
import { createPortal } from "react-dom";
import { homePath } from "../display-path.js";
import { motion } from "motion/react";
import { type ReactNode, useId, useState } from "react";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
import { useSettingsDirty, useSettingsDraft } from "./SettingsDraftGuard.js";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import { useEffect } from "react";

const EASE = [0.32, 0.72, 0, 1] as const;

/** A titled card that groups related rows on one settings page. */
export function SettingsSection({ title, description, info, action, children, card = true }: {
  title?: string;
  description?: string;
  /** Background for the whole section, behind an (i) next to the title instead of a paragraph. */
  info?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  card?: boolean;
}) {
  return <section className="settings-section" data-semantic-id="settings-section">
    {title ? <div className="settings-section-head" data-has-action={action ? "true" : undefined}>
      <div><h3>{title}{info ? <SettingsInfo title={title}>{info}</SettingsInfo> : null}</h3>{description ? <p>{description}</p> : null}</div>
      {action}
    </div> : null}
    {card ? <div className="settings-card">{children}</div> : children}
  </section>;
}

/**
 * Progressive disclosure for secondary settings. The body stays mounted while collapsed so an
 * unsaved draft inside it is never discarded by closing the section.
 */
export function SettingsDisclosure({ title, summary, children, defaultOpen = false }: {
  title: string;
  summary?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return <div className="settings-disclosure" data-open={open} data-semantic-id="settings-disclosure">
    <Button unstyled type="button" className="settings-disclosure-toggle" aria-expanded={open} aria-controls={bodyId}
      onClick={() => setOpen((current) => !current)}>
      <span className="settings-disclosure-text"><span className="settings-disclosure-title"><strong>{title}</strong></span>{summary ? <span className="settings-disclosure-summary">{summary}</span> : null}</span>
      <motion.span className="settings-disclosure-chevron" aria-hidden="true" initial={false}
        animate={{ rotate: open ? 180 : 0 }} transition={{ duration: 0.2, ease: EASE }}><ChevronDown /></motion.span>
    </Button>
    <motion.div id={bodyId} className="settings-disclosure-body" initial={false} inert={!open} aria-hidden={!open}
      animate={{ height: open ? "auto" : 0, opacity: open ? 1 : 0 }} transition={{ duration: 0.24, ease: EASE }}>
      <div className="settings-disclosure-inner">{children}</div>
    </motion.div>
  </div>;
}

/** Icon-only action with a hover/focus label. Every settings row action uses this. */
export function SettingsIconButton({ label, icon: Icon, onClick, disabled, spinning, tone = "default", type = "button" }: {
  label: string;
  icon: LucideIcon;
  onClick?(): void;
  disabled?: boolean;
  spinning?: boolean;
  tone?: "default" | "primary";
  type?: "button" | "submit";
}) {
  return <Tooltip.Root>
    <Tooltip.Trigger render={<Button type={type} variant={tone === "primary" ? "default" : "outline"} size="icon-sm"
      className="settings-icon-button" aria-label={label} disabled={disabled} onClick={onClick} />}>
      <Icon className={spinning ? "spin" : undefined} aria-hidden="true" />
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Positioner side="top" sideOffset={6} className="settings-tooltip-positioner">
        <Tooltip.Popup className="settings-tooltip">{label}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>;
}

/** The (i) affordance: the full explanation lives here so the row keeps one short line. */
export function SettingsInfo({ title, children }: { title: ReactNode; children: ReactNode }) {
  return <Popover>
    <PopoverTrigger openOnHover delay={150} render={<button type="button" className="settings-info" aria-label={`About ${typeof title === "string" ? title : "this setting"}`} />}>
      <Info aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent side="top" align="start" className="settings-info-popover">
      <strong>{title}</strong>
      <div>{children}</div>
    </PopoverContent>
  </Popover>;
}

/**
 * The one settings line, on a 3/7 grid: name and (i) on the left, the control on the right.
 * `description` and `info` both explain, so they live behind the (i). Anything showing current state
 * (a value, a result, an error) goes in `status`, which stays visible under the control.
 * Names are at most three words and may wrap. Expanded editors go in `children`.
 */
export function SettingsRow({ title, description, info, control, children, status, semanticId, htmlFor }: {
  title: ReactNode;
  description?: ReactNode;
  info?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  /** Current state, a transient result or an error, shown under the control. */
  status?: ReactNode;
  semanticId?: string;
  htmlFor?: string;
}) {
  const about = description || info ? <>
    {description ? <div className="settings-info-part">{description}</div> : null}
    {info ? <div className="settings-info-part">{info}</div> : null}
  </> : null;
  return <div className="settings-row settings-line" data-semantic-id={semanticId}>
    <div className="settings-line-head">
      {htmlFor ? <label htmlFor={htmlFor} className="settings-line-title">{title}</label> : <span className="settings-line-title">{title}</span>}
      {about ? <SettingsInfo title={title}>{about}</SettingsInfo> : null}
    </div>
    {control || status ? <div className="settings-line-side">
      {control ? <div className="settings-line-control">{control}</div> : null}
      {status ? <div className="settings-line-status">{status}</div> : null}
    </div> : null}
    {children ? <div className="settings-line-body">{children}</div> : null}
  </div>;
}

/**
 * The one text-input pattern. The value saves with Enter or the check button, which appears only
 * once the draft differs; Escape reverts. Re-key it on the saved value to reset after outside changes.
 */
export function SettingsTextField({ id, value, onSave, label, placeholder, disabled, pending, mono, required, maxLength, saveLabel = "Save", saveIcon = Check, clearOnSave = false, wide = false }: {
  id?: string;
  value: string;
  onSave(value: string): void | Promise<unknown>;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  pending?: boolean;
  mono?: boolean;
  required?: boolean;
  maxLength?: number;
  saveLabel?: string;
  saveIcon?: LucideIcon;
  clearOnSave?: boolean;
  wide?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const dirty = draft.trim() !== value.trim() && (!required || draft.trim().length > 0);
  useSettingsDraft(dirty && !clearOnSave);
  const submit = () => {
    if (!dirty || disabled || pending) return;
    void Promise.resolve(onSave(draft.trim())).then(() => { if (clearOnSave) setDraft(""); });
  };
  return <form className="settings-text-field" data-wide={wide} data-mono={mono} onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <Input id={id} value={draft} placeholder={placeholder} aria-label={label} maxLength={maxLength} spellCheck={false}
      disabled={disabled || pending} onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => {
        // Moving to the field's own save button is not leaving it.
        if (event.relatedTarget instanceof Node && event.currentTarget.form?.contains(event.relatedTarget)) return;
        if (!clearOnSave) submit();
      }}
      onKeyDown={(event) => { if (event.key === "Escape" && draft !== value) { event.preventDefault(); event.stopPropagation(); setDraft(value); } }} />
    <motion.span className="settings-text-field-action" initial={false}
      animate={{ opacity: dirty ? 1 : 0, scale: dirty ? 1 : 0.85, width: dirty ? "auto" : 0 }} transition={{ duration: 0.16, ease: EASE }}>
      <SettingsIconButton type="submit" label={saveLabel} icon={saveIcon} tone="primary" disabled={!dirty || disabled || pending} spinning={false} />
    </motion.span>
  </form>;
}

/** A whole path, home shortened to ~, selectable and wrapping, with a copy button. Never truncated. */
export function SettingsPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return <span className="settings-path">
    <code title={path}>{homePath(path)}</code>
    <SettingsIconButton label={copied ? "Copied" : "Copy path"} icon={copied ? Check : Copy} onClick={() => {
      void navigator.clipboard?.writeText(path).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); });
    }} />
  </span>;
}

/**
 * One answer to "did that save?": changes save on their own, and this shows where they are.
 * Unsaved means a text field is mid-edit; it saves on Enter or when you leave the field.
 */
export function SettingsSaveStatus() {
  const dirty = useSettingsDirty();
  const queryClient = useQueryClient();
  const saving = useIsMutating({ predicate: (mutation) => mutation.options.meta?.kind !== "reload" }) > 0;
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      if (event.mutation.options.meta?.kind === "reload") return;
      setSaved(true);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setSaved(false), 1600);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [queryClient]);
  const state = saving ? "saving" : dirty ? "dirty" : saved ? "saved" : undefined;
  return <span className="settings-save-status" aria-live="polite">
    <AnimatePresence mode="wait" initial={false}>
      {state ? <motion.span key={state} data-state={state} className="settings-save-pill"
        initial={{ opacity: 0, y: -3 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 3 }} transition={{ duration: 0.16 }}>
        {state === "saving" ? "Saving…" : state === "dirty" ? <><span className="settings-save-dot" aria-hidden="true" />Unsaved</> : <><Check aria-hidden="true" />Saved</>}
      </motion.span> : null}
    </AnimatePresence>
  </span>;
}

interface SubpageHost { host: HTMLElement | null; page: string }
const SubpageContext = createContext<SubpageHost | null>(null);

/** Lets a leaf open a drill-in that replaces the whole settings page, under one breadcrumb. */
export function SettingsSubpageProvider({ host, page, children }: SubpageHost & { children: ReactNode }) {
  return <SubpageContext value={{ host, page }}>{children}</SubpageContext>;
}

/**
 * A drill-in (one policy, one plugin's settings). It renders at the top of the page with a
 * breadcrumb back to the page it came from, and hides that page while open. The opener keeps
 * its own state, so closing returns exactly where you were.
 */
export function SettingsSubpage({ title, onBack, actions, children }: {
  title: ReactNode;
  onBack(): void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const context = use(SubpageContext);
  useEffect(() => {
    context?.host?.closest(".settings-main-scroll")?.scrollTo({ top: 0 });
  }, [context?.host]);
  const body = <motion.div className="settings-subpage" data-semantic-id="settings-subpage"
    initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.22, ease: EASE }}>
    <nav className="settings-breadcrumb" aria-label="Breadcrumb">
      <button type="button" className="settings-breadcrumb-back" onClick={onBack}>
        <ChevronLeft aria-hidden="true" /><span>{context?.page ?? "Back"}</span>
      </button>
      <ChevronRight className="settings-breadcrumb-sep" aria-hidden="true" />
      <span className="settings-breadcrumb-current" aria-current="page">{title}</span>
      {actions ? <span className="settings-breadcrumb-actions">{actions}</span> : null}
    </nav>
    <div className="settings-subpage-body">{children}</div>
  </motion.div>;
  return context?.host ? createPortal(body, context.host) : body;
}
