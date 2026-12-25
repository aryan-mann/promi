import { ChevronRight } from "lucide-react";
import { memo } from "react";

import { Button } from "./ui/button.js";
import { useWorkDisclosure } from "./WorkExpansion.js";
import { ChatMarkdownSource } from "./ChatMarkdownSource.js";

export const Reasoning = memo(function Reasoning({ text }: { text: string }) {
  const [open, setOpen] = useWorkDisclosure(false);
  const content = text.trim();
  if (!content) return null;
  if (Array.from(content).length < 200) {
    return (
      <div className="reasoning reasoning-inline markdown" data-semantic-id="short-reasoning">
        <ChatMarkdownSource>{content}</ChatMarkdownSource>
      </div>
    );
  }
  return (
    <div className="reasoning" data-semantic-id="reasoning">
      <Button unstyled type="button" className="reasoning-head"
        onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <ChevronRight className={open ? "tool-caret open" : "tool-caret"} aria-hidden="true" />
        Reasoning
      </Button>
      {open ? <div className="reasoning-body markdown"><ChatMarkdownSource>{content}</ChatMarkdownSource></div> : null}
    </div>
  );
});
