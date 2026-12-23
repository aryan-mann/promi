import { createContext, use, useMemo, useState, type ReactNode, type SetStateAction } from "react";
import { ChevronsDownUp, ChevronsUpDown, ListEnd } from "lucide-react";
import { ChatActionMenuItem } from "./ChatHeaderActions.js";

export type WorkExpansionMode = "collapsed" | "latest" | "all";
export function nextWorkExpansion(mode?: WorkExpansionMode): WorkExpansionMode {
  return mode === "collapsed" ? "latest" : mode === "latest" ? "all" : "collapsed";
}
export function expandedWork(mode: WorkExpansionMode, latest: boolean): boolean {
  return mode === "all" || (mode === "latest" && latest);
}
interface Command { mode: WorkExpansionMode; revision: number; sessionId: string | undefined }
const ExpansionContext = createContext<{ command: Command | null; cycle(): void } | null>(null);
const LatestTurnContext = createContext(false);

export function WorkExpansionProvider({ sessionId, children }: { sessionId: string | undefined; children: ReactNode }) {
  const [selection, setSelection] = useState<{ sessionId: string | undefined; command: Command | null }>({ sessionId, command: null });
  const command = selection.sessionId === sessionId ? selection.command : null;
  // Reset the toolbar override on navigation without remounting the composer or dialogs.
  if (selection.sessionId !== sessionId) setSelection({ sessionId, command: null });
  const value = useMemo(() => ({ command, cycle: () => setSelection((previous) => {
    const current = previous.sessionId === sessionId ? previous.command : null;
    return { sessionId, command: { sessionId, mode: nextWorkExpansion(current?.mode), revision: (current?.revision ?? 0) + 1 } };
  }) }), [command, sessionId]);
  return <ExpansionContext value={value}>{children}</ExpansionContext>;
}

export function WorkExpansionTurn({ latest, children }: { latest: boolean; children: ReactNode }) {
  return <LatestTurnContext value={latest}>{children}</LatestTurnContext>;
}

/** A new toolbar command supersedes local choices without remounting inline forms. */
export function useWorkDisclosure(defaultOpen: boolean): readonly [boolean, (value: SetStateAction<boolean>) => void] {
  const command = use(ExpansionContext)?.command ?? null;
  const latest = use(LatestTurnContext);
  const [local, setLocal] = useState<{ command: Command | null; latest: boolean; open: boolean }>();
  const open = local && local.command === command && local.latest === latest
    ? local.open : command ? expandedWork(command.mode, latest) : defaultOpen;
  return [open, (value) => setLocal({ command, latest, open: typeof value === "function" ? value(open) : value })];
}

export function WorkExpansionMenuItem() {
  const context = use(ExpansionContext);
  if (!context) return null;
  const next = nextWorkExpansion(context.command?.mode);
  const title = next === "collapsed" ? "Collapse all activity" : next === "latest" ? "Expand only the last turn’s activity" : "Expand all activity";
  const Icon = next === "collapsed" ? ChevronsDownUp : next === "latest" ? ListEnd : ChevronsUpDown;
  return <ChatActionMenuItem aria-label={title}
    data-semantic-id="work-expansion-toggle" onClick={context.cycle}>
    <Icon aria-hidden="true" />
    {title}
  </ChatActionMenuItem>;
}
