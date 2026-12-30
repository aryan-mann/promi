import { BookOpen, ChevronDown, FileText, MessageSquareText, Terminal, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { decodeXmlEntities, readDesignComments, readPromptContext, readSentPicks, type XmlContentBlock } from "@promi/protocol";
import { useOptionalCanvas } from "../canvas/actions.js";
import { canvasRequest } from "../canvas/types.js";
import { SentPicks } from "../picking/SentPicks.js";
import { Button } from "./ui/button.js";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.js";
import "./sent-context.css";

export interface SentContext {
  chip: ReactNode;
  /** Template arguments remain literal user data, not another UI envelope. */
  note?: string;
}

type ChipLabel = { icon: LucideIcon; label: string };
export function SentDetails({ icon: Icon, label, children }: ChipLabel & { children: ReactNode }) {
  return <Popover>
    <PopoverTrigger className="sent-context-chip">
      <span><Icon aria-hidden="true" /><span dir="auto">{label}</span><ChevronDown aria-hidden="true" /></span>
    </PopoverTrigger>
    <PopoverContent className="sent-context-details" align="end" side="top">
      <PopoverTitle>{label}</PopoverTitle>
      {children}
    </PopoverContent>
  </Popover>;
}

function SentReference({ icon: Icon, label, path, review, semanticId }: ChipLabel & {
  path?: string; review?: boolean; semanticId: string;
}) {
  const canvas = useOptionalCanvas();
  const caption = <span><Icon aria-hidden="true" /><span dir="auto">{label}</span></span>;
  const props = { className: "sent-context-chip", "data-semantic-id": semanticId, title: label };
  if (!canvas || !path?.startsWith("/")) return <span {...props}>{caption}</span>;
  return <Button unstyled type="button" {...props} aria-label={`Open ${label}`}
    onClick={() => canvas.open(review ? canvasRequest("review", { repoPath: path }) : canvasRequest("file", { path }))}>
    {caption}
  </Button>;
}

export function sentReference(block: XmlContentBlock): SentContext {
  const get = (name: string) => block.attributes.find(attribute => attribute.name === name)?.value;
  if (block.tagName === "promi:review-set") {
    const count = get("count");
    const label = count ? `${count} review ${count === "1" ? "comment" : "comments"}` : "Review comments";
    return { chip: <SentReference icon={MessageSquareText} label={label} path={get("repo")} review semanticId="review-set-reference" /> };
  }
  if (block.tagName === "promi:skill") {
    return { chip: <SentReference icon={BookOpen} label={get("name") || "Skill"} path={get("location")} semanticId="skill-reference" /> };
  }
  const name = get("name") || "Attached file";
  const warning = get("warning");
  const label = warning ? `${name} · ${warning}` : name;
  if (!get("path") && block.body.trim()) {
    return { chip: <SentDetails icon={FileText} label={label}><pre>{decodeXmlEntities(block.body)}</pre></SentDetails> };
  }
  return { chip: <SentReference icon={FileText} label={label} path={get("path")} semanticId="attachment-reference" /> };
}

export function sentDesignComments(block: XmlContentBlock): SentContext | undefined {
  const design = readDesignComments(block);
  return design && { chip: <SentReference icon={MessageSquareText} {...design} semanticId="design-comments-reference" /> };
}

export function sentPicks(block: XmlContentBlock): SentContext | undefined {
  const picks = readSentPicks(block);
  return picks && { chip: <SentPicks picks={picks} /> };
}

export function sentPrompt(block: XmlContentBlock): SentContext | undefined {
  const template = readPromptContext(block);
  return template && {
    chip: <SentDetails icon={Terminal} label={`/${template.name}`}><pre>{template.prompt}</pre></SentDetails>,
    note: template.note,
  };
}
