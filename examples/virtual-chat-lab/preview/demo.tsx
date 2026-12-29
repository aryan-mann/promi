import { createRoot } from "react-dom/client";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MessagesSquare, Moon, Sun, Plus, SquareTerminal, ArrowUpRight } from "lucide-react";
import "../styles.css";
import { applyTheme } from "../theme.js";
import { LinkedRows, LinkedPage, useChange } from "../virtual/linked.js";
import { Button } from "../components/ui/button.js";
import { Textarea } from "../components/ui/textarea.js";
import { Bubble, BubbleContent } from "../components/ui/bubble.js";
import { WorkspacePalette } from "../components/ThemeBackdrop.js";
import { SidebarLayout } from "../components/SidebarLayout.js";
import { SettingsNavigationProvider } from "../components/SettingsNavigation.js";
import { ComposerNavButton, useWorkspaceNavigation } from "../components/WorkspaceNavigation.js";
import { PeekIsland, PeekIslandButton, usePeekIsland, usePhoneIslandReveal } from "../components/PeekIsland.js";
import { MobileConversationComposer } from "../components/MobileComposerWorkspace.js";
import { ComposerOverlay } from "../components/ComposerOverlay.js";
import { ComposerSendControls } from "../components/composer/ComposerSendControls.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import idle from "../public/assets/promi/promi-idle.png";
import "./demo.css";

const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } } });
applyTheme("auto");
const root = document.getElementById("root");
if (!root) throw Error("Missing root");
type Turn = { question: string; answer: string; linked?: { id: string; title: string } };
type Navigation = { selected?: string; open(id?: string): void };
function NavigationIsland({ selected, open }: Navigation) {
  const mobile = useMobileLayout();
  const { navOpen, setNavOpen } = useWorkspaceNavigation();
  const island = usePeekIsland({ storageKey: "promi-nav-pinned", isPeek: (v): v is "chats" => v === "chats" });
  usePhoneIslandReveal(island, mobile, navOpen, setNavOpen);
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  function pick(id?: string) {
    if (mobile) setNavOpen(false); else island.dismiss();
    open(id);
  }
  return <PeekIsland state={island} side="left" label="Promi" semanticId="nav-island" testId="utility-bar"
    id="mobile-nav-island" revealed={mobile ? navOpen : undefined} panelLabel="Chats" buttons={<>
      <div className="nav-island-actions"><Button unstyled className="utility-button" aria-label="Ask Promi" title="Ask Promi" onClick={() => pick()}><Plus /></Button></div>
      <span className="peek-island-divider" />
      <PeekIslandButton label="Chats" active={!!island.peek} pinned={island.pinned} testId="toggle-chats"
        onClick={() => island.toggle("chats")} onHover={() => island.hoverOpen("chats")}
        onActivate={() => { if (island.pinned) island.close(); else { island.open("chats"); island.setPinned(true); } }}><MessagesSquare /></PeekIslandButton>
      <Button unstyled className="utility-button" aria-label="Switch appearance" onClick={() => {
        applyTheme(dark ? "light" : "dark"); setDark(!dark);
      }}>{dark ? <Sun /> : <Moon />}</Button>
    </>}>
    <div className="nav-peek-chats"><div className="sidebar"><div className="chat-list">
      <Button unstyled className={selected ? "chat-row" : "chat-row active"} onClick={() => pick()}>
        <span className="chat-title-row"><img width="22" alt="" src={idle} /><span className="chat-title">Main Chat</span></span>
      </Button>
      <LinkedRows active={selected} open={pick} />
    </div></div></div>
  </PeekIsland>;
}

// Only a local scripted conversation. No freeform request or terminal output goes to a model.
function Preview() {
  const mobile = useMobileLayout();
  const [selected, select] = useState<string | undefined>(() => sessionStorage.getItem("linked-chat") ?? undefined);
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const change = useChange();
  function open(id?: string) {
    if (id) sessionStorage.setItem("linked-chat", id);
    else sessionStorage.removeItem("linked-chat");
    select(id);
  }
  async function submit() {
    const question = text.trim();
    if (!question || change.isPending) return;
    const pane = /\becho\b/i.test(question) ? "Echo test" : /\bcodex\b/i.test(question) ? "Codex" : undefined;
    const respond = (answer: string, linked?: Turn["linked"]) => setTurns(old => [...old, { question, answer, linked }]);
    setText("");
    if (!pane || !/\b(link|open|add|connect|attach|restore|show|bring)\b/i.test(question) || /\b(not|don’t|don't|never)\b/i.test(question)) {
      respond('This preview has two disposable panes. Try “Link Codex” or “Link Echo”.'); return;
    }
    try {
      const result = await change.mutateAsync({ kind: "link", pane });
      const chat = result.chats.find(c => c.pane === pane && !c.archived);
      if (!chat) throw Error();
      respond(`${chat.title} is in Chats. Type directly in the terminal.`, chat);
    } catch { respond("That pane is unavailable."); }
  }
  const c = (name: string) => mobile ? `mobile-${name}` : name;
  return <SidebarLayout utilityBar={<NavigationIsland selected={selected} open={open} />} sidebar={null}
    canvasAvailable={false} onOpenConversation={() => open()}>
    {selected ? <LinkedPage key={selected} id={selected} leave={() => open()} /> :
      <main className="chat" data-semantic-id="conversation">
        {turns.length > 0 && <div className="lab-turns" role="log" key={turns.length} ref={node => { if (node) node.scrollTop = node.scrollHeight; }}>
          {turns.map(({ question, answer, linked }, i) => <div className="lab-turn" key={i}>
            <Bubble variant="tinted" align="end"><BubbleContent className="message-body">{question}</BubbleContent></Bubble>
            <Bubble variant="ghost"><BubbleContent className="message-body">{answer}</BubbleContent></Bubble>
            {linked && <Button variant="outline" onClick={() => open(linked.id)}><SquareTerminal />Open {linked.title}<ArrowUpRight /></Button>}
          </div>)}
        </div>}
        <MobileConversationComposer><ComposerOverlay>
          {!turns.length && <h1 className="new-chat-prompt"><img alt="Promi" width="88" src={idle} />What are we working on?</h1>}
          <div className="composer-area lab-compose">
            <div className={c("composer-line")}><div className={c("composer-row")}>
              <div className={mobile ? "mobile-composer-field" : "composer"}><div className={c("composer-input-row")}>
                <Textarea className={c("composer-textarea")} rows={1} aria-label="Message Promi" placeholder='Try “Link the Codex pane”' value={text}
                  onChange={e => setText(e.target.value)} onKeyDown={e => {
                    if (!mobile && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
                  }} />
                <div className={c("composer-controls")}><ComposerSendControls mobile={mobile} action={{ kind: "submit", primary: "send", alternate: undefined, disabled: !text.trim() || change.isPending, submit }} /></div>
              </div></div>
            </div></div>
            {mobile && <ComposerNavButton />}
            <small>Preview · Scripted replies</small>
          </div>
        </ComposerOverlay></MobileConversationComposer>
      </main>}
  </SidebarLayout>;
}
createRoot(root).render(<QueryClientProvider client={client}><WorkspacePalette />
  <SettingsNavigationProvider settingsOpen={false} openSettings={() => {}}><Preview /></SettingsNavigationProvider>
</QueryClientProvider>);
