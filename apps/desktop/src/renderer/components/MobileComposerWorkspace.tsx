import { Sparkles } from "lucide-react";
import { Activity, createContext, use, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useMobileLayout } from "../use-mobile-layout.js";
import { Button } from "./ui/button.js";

export interface MobileComposerTarget {
  host: HTMLElement | null;
  conversationVisible: boolean;
}
export const MobileComposerContext = createContext<MobileComposerTarget | undefined>(undefined);

/** Keep conversation context and component state while its DOM lives outside hidden panels. */
export function MobileConversationComposer({ children }: { children: ReactNode }) {
  const target = use(MobileComposerContext);
  const mobile = useMobileLayout();
  if (!mobile) return children;
  if (!target?.host) return null;
  return createPortal(<Activity mode={target.conversationVisible ? "visible" : "hidden"}>{children}</Activity>, target.host);
}

/** Size the actual footer rather than assuming the old navigation bar's fixed height. */
export function MobileComposerHost({ onHost, children }: { onHost(node: HTMLDivElement | null): void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    const workspace = element?.closest<HTMLElement>('[data-testid="workspace-shell"]');
    if (!element || !workspace) return;
    const update = () => {
      const height = element.getBoundingClientRect().height;
      // The islands can cover the context strip, not the pending work, draft or safe area.
      const chips = element.querySelector(".composer-context-float")?.getBoundingClientRect().height ?? 0;
      workspace.style.setProperty("--mobile-composer-inset", `${Math.ceil(height)}px`);
      workspace.style.setProperty("--mobile-peek-inset", `${Math.ceil(height - chips)}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(element); update();
    return () => {
      observer.disconnect();
      workspace.style.removeProperty("--mobile-composer-inset");
      workspace.style.removeProperty("--mobile-peek-inset");
    };
  }, []);
  return <div ref={root} className="mobile-composer-host" data-semantic-id="persistent-composer" data-testid="persistent-composer">
    <div ref={onHost} className="mobile-conversation-composer-target" />
    {children}
  </div>;
}

/**
 * Off a conversation, the bottom of the screen is still where you talk to Promi. This is a
 * launcher, not a second composer: tapping it opens the real Ask Promi chat as a sheet.
 */
export function AskPromiLauncher({ onOpen, disabled, unsent = false }: { onOpen(): void; disabled: boolean; unsent?: boolean }) {
  return <Button unstyled type="button" className="ask-promi-launcher" data-semantic-id="ask-promi-launcher" data-testid="ask-promi-launcher"
    data-unsent={unsent || undefined} disabled={disabled} onClick={onOpen} aria-haspopup="dialog">
    <Sparkles aria-hidden="true" /><span>{unsent ? "Finish your message to Promi…" : "Ask Promi…"}</span>
  </Button>;
}
