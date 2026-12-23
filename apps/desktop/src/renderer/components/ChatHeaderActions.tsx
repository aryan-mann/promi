import { Dialog } from "@base-ui/react/dialog";
import { Menu, MessageSquareMore, X } from "lucide-react";
import { createContext, use, type ReactElement, type ReactNode } from "react";
import { useMobileLayout } from "../use-mobile-layout.js";
import { Button } from "./ui/button.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu.js";

const ChatActionSurface = createContext<"menu" | "sheet" | "panel">("menu");

/** One action handler for menu, sheet, and panel presentations. */
export function ChatActionMenuItem({ children, onClick, disabled, className, render, ...props }: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  render?: ReactElement;
  title?: string;
  "aria-label"?: string;
  "data-testid"?: string;
  "data-semantic-id"?: string;
}) {
  const surface = use(ChatActionSurface);
  if (surface === "panel") {
    return <Button unstyled type="button" className={`mobile-chat-action ${className ?? ""}`} disabled={disabled} onClick={onClick} {...props}>{children}</Button>;
  }
  if (surface === "sheet") {
    return <Dialog.Close render={render ?? <Button unstyled />} nativeButton={render === undefined} className={`mobile-chat-action ${className ?? ""}`}
      disabled={disabled} onClick={onClick} {...props}>{children}</Dialog.Close>;
  }
  return <DropdownMenuItem render={render} disabled={disabled} onClick={onClick} className={className} {...props}>{children}</DropdownMenuItem>;
}

/**
 * Phone chat settings: a nav-island button slides in a drawer from the left edge with model, cost,
 * context and the chat's actions.
 */
export function ChatSettingsSheet({ children, settings }: { children?: ReactNode; settings: ReactNode }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger render={<Button unstyled />} className="utility-button peek-island-button"
        data-testid="chat-settings-trigger" data-semantic-id="chat-settings-trigger" aria-label="This chat's settings" title="This chat">
        <MessageSquareMore aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="mobile-chat-settings-backdrop" />
        <Dialog.Popup className="mobile-chat-settings" data-testid="chat-settings-sheet" data-semantic-id="chat-settings-sheet">
          <header className="mobile-chat-settings-heading">
            <Dialog.Title>Chat settings</Dialog.Title>
            <Dialog.Close render={<Button unstyled />} className="mobile-chat-settings-close" aria-label="Close chat settings">
              <X aria-hidden="true" />
            </Dialog.Close>
          </header>
          <div className="mobile-chat-settings-body" data-semantic-id="chat-settings-fields" data-testid="chat-settings-fields">
            {settings}
            {children ? <div className="mobile-chat-settings-actions" data-semantic-id="chat-settings-actions" data-testid="chat-settings-actions">
              <ChatActionSurface value="sheet">{children}</ChatActionSurface>
            </div> : null}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The chat's actions as a plain list, for the island's This chat panel. */
export function ChatActionsPanel({ children }: { children: ReactNode }) {
  return <div className="chat-actions-panel" data-semantic-id="chat-actions" data-testid="chat-actions-panel">
    <ChatActionSurface value="panel">{children}</ChatActionSurface>
  </div>;
}

/** Desktop chat actions menu. On phones the same actions live in ChatSettingsSheet beside the composer. */
export function ChatHeaderActions({ children }: { children: ReactNode }) {
  const mobile = useMobileLayout();
  if (mobile) return null;
  return (
    <div className="chat-head-actions" data-testid="chat-header-actions" data-semantic-id="chat-header-actions">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" />}
          className="chat-head-overflow" data-testid="chat-actions-trigger" data-semantic-id="chat-actions-menu"
          title="Chat actions" aria-label="Chat actions"><Menu aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="chat-head-menu w-72 max-w-[calc(100vw-24px)]">
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
