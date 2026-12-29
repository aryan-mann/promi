import { useState, type ComponentType } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Archive, Ellipsis, Link2, Pencil, Pin, PinOff, SquareTerminal } from "lucide-react";
import { z } from "zod";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../components/ui/dropdown-menu.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import { ComposerNavButton } from "../components/WorkspaceNavigation.js";
import { TerminalSurface } from "./terminal.js";
import "./linked.css";

const identity = z.string().min(1).max(128);
const record = z.object({
  id: identity,
  provider: identity,
  pane: identity,
  title: z.string().max(80),
  archived: z.boolean(),
  pinned: z.boolean(),
});
const catalog = z.object({
  chats: z.array(record),
});
type Chat = z.infer<typeof record>;
export type Pane = "Codex" | "Echo test";
type Edit =
  | { kind: "link"; pane: Pane }
  | { kind: "rename"; id: string; title: string }
  | { kind: "archive" | "restore" | "pin"; id: string };
export type SurfaceProps = { id: string; title: string };
type Provider = { Icon: typeof SquareTerminal; Surface: ComponentType<SurfaceProps> };
const providers = new Map<string, Provider>([["terminal", { Icon: SquareTerminal, Surface: TerminalSurface }]]);
const key = ["lab", "links"];
async function request(edit?: Edit) {
  const res = await fetch(
    "/lab/links",
    edit ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(edit) } : {},
  );
  if (!res.ok) throw Error("Could not update linked chats.");
  return catalog.parse(await res.json());
}
const list = { queryKey: key, queryFn: () => request(), retry: false };
export function useChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (edit: Edit) => request(edit),
    retry: false,
    onSuccess: (data) => client.setQueryData(key, data),
  });
}
export function LinkedRows({ active, open }: { active?: string; open(id: string): void }) {
  // The fixture lacks app-state invalidations. Keep an already pinned chat list fresh.
  const { data } = useQuery({ ...list, refetchInterval: 2000 });
  const chats = data?.chats ?? [];
  const visible = chats.filter((c) => !c.archived).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  if (!visible.length) return null;
  return (
    <section className="linked-rows" data-semantic-id="linked-chats">
      {visible.map((c) => {
        const Icon = providers.get(c.provider)?.Icon ?? Link2;
        return (
          <div className="chat-list-item" key={c.id}>
            <Button
              unstyled
              type="button"
              className={active === c.id ? "chat-row active" : "chat-row"}
              aria-current={active === c.id ? "page" : undefined}
              onClick={() => open(c.id)}
            >
              <span className="chat-title-row">
                <Icon size={15} />
                <span className="chat-title">{c.title}</span>
                {c.pinned && <Pin size={12} />}
              </span>
            </Button>
          </div>
        );
      })}
    </section>
  );
}
export function LinkedPage({ id, leave }: { id: string; leave(): void }) {
  const mobile = useMobileLayout();
  const { data, isPending } = useQuery(list);
  const chat = data?.chats.find((c) => c.id === id && !c.archived);
  const provider = chat && providers.get(chat.provider);
  if (!chat || !provider)
    return (
      <div className="linked-empty">
        {isPending ? (
          "Opening…"
        ) : (
          <>
            This linked chat is unavailable.
            <Button variant="outline" onClick={leave}>
              Back to chats
            </Button>
          </>
        )}
      </div>
    );
  const { Icon, Surface } = provider;
  return (
    <section className="linked-page" data-semantic-id="linked-chat">
      <header>
        {mobile ? <ComposerNavButton /> : <Icon size={17} />}
        <strong>{chat.title}</strong>
        <Actions chat={chat} leave={leave} />
      </header>
      <Surface id={id} title={chat.title} />
    </section>
  );
}
function Actions({ chat, leave }: { chat: Chat; leave(): void }) {
  const [editing, setEditing] = useState(false);
  const change = useChange();
  const id = chat.id;
  return (
    <>
      {change.isError && <span role="alert">Change failed</span>}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon" variant="ghost" aria-label="Linked chat actions" />}>
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem onClick={() => setEditing(true)}>
            <Pencil />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => change.mutate({ kind: "pin", id })}>
            {chat.pinned ? (
              <>
                <PinOff />
                Unpin
              </>
            ) : (
              <>
                <Pin />
                Pin
              </>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => change.mutate({ kind: "archive", id }, { onSuccess: leave })}>
            <Archive />
            Archive link
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogTitle>Rename chat</DialogTitle>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const title = new FormData(e.currentTarget).get("title");
              if (typeof title === "string" && title.trim())
                change.mutate({ kind: "rename", id, title: title.trim() }, { onSuccess: () => setEditing(false) });
            }}
          >
            <Input aria-label="Chat title" name="title" maxLength={80} defaultValue={chat.title} required />
            <Button type="submit">Save</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
