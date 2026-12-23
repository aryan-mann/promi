import { useCallback, useEffect, useState, type RefObject } from "react";

import type { SidebarHandle } from "../components/Sidebar.js";
import { flash } from "../flash.js";

interface AskPanelOptions {
  mobile: boolean;
  sidebarRef: RefObject<SidebarHandle | null>;
  askPromiRoute: boolean;
  openProfileChat(): void;
}

/** Ask Promi beside the page: closed until asked for, and ⌘J toggles it anywhere. */
export function useAskPanel({ mobile, sidebarRef, askPromiRoute, openProfileChat }: AskPanelOptions) {
  const [askPanelOpen, setAskPanelOpen] = useState(false);
  // Narrow desktop windows make room for Promi by folding the chat list, as the canvas already does.
  const roomForAskPanel = useCallback(() => {
    if (!mobile && window.innerWidth < 1360) sidebarRef.current?.collapse();
  }, [mobile]);
  const openAskPanel = useCallback(() => {
    // Ask Promi is already the page, or already open beside it: point at it.
    if (askPromiRoute) { flash("conversation"); return; }
    if (askPanelOpen) { flash("ask-promi"); return; }
    roomForAskPanel();
    setAskPanelOpen(true);
  }, [askPanelOpen, askPromiRoute, roomForAskPanel]);
  const closeAskPanel = useCallback(() => setAskPanelOpen(false), []);
  const expandAskPanel = useCallback(() => {
    setAskPanelOpen(false);
    openProfileChat();
  }, [openProfileChat]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "j") {
        event.preventDefault();
        setAskPanelOpen((value) => { if (!value) roomForAskPanel(); return !value; });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [roomForAskPanel]);
  return { askPanelOpen, openAskPanel, closeAskPanel, expandAskPanel };
}
