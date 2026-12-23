import { browseFolders } from "@promi/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowUp, ChevronRight, Folder, FolderOpen, House, LoaderCircle } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "./ui/dialog.js";
import { Input } from "./ui/input.js";

/**
 * A folder chooser that works the same in every window (browser, phone, desktop app). A web page
 * can't learn a folder's real location from the system picker, so this browses folder names
 * through Promi instead. Choosing only hands back a path; the caller decides what to do with it.
 */
export function FolderPickerButton({ label = "Choose folder…", title = "Choose a folder", chooseLabel = "Choose", startPath, disabled, onChoose, className, children }: {
  label?: string;
  title?: string;
  chooseLabel?: string;
  /** Where browsing starts; home when omitted or unavailable. */
  startPath?: string;
  disabled?: boolean;
  onChoose(path: string): void;
  className?: string;
  /** Replaces the default button contents. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" variant="secondary" size="sm" className={className} disabled={disabled} onClick={() => setOpen(true)}
      data-semantic-id="folder-picker-button">
      {children ?? <><FolderOpen aria-hidden="true" />{label}</>}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="folder-picker sm:max-w-lg" data-semantic-id="folder-picker">
        {open ? <FolderBrowser title={title} chooseLabel={chooseLabel} startPath={startPath}
          onCancel={() => setOpen(false)} onChoose={(path) => { setOpen(false); onChoose(path); }} /> : null}
      </DialogContent>
    </Dialog>
  </>;
}

function FolderBrowser({ title, chooseLabel, startPath, onCancel, onChoose }: {
  title: string; chooseLabel: string; startPath?: string; onCancel(): void; onChoose(path: string): void;
}) {
  const connection = useCoreConnection();
  const [path, setPath] = useState<string | undefined>(startPath?.trim() || undefined);
  const listing = useQuery({
    queryKey: ["folder-picker", connection?.httpOrigin, path ?? "~"],
    queryFn: ({ signal }) => browseFolders(connection!, path, signal),
    enabled: Boolean(connection),
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 5_000,
  });
  const current = listing.data;
  const [draft, setDraft] = useState("");
  useEffect(() => { if (current) setDraft(tildePath(current.path, current.home)); }, [current]);
  // A start path that no longer exists falls back to home rather than a dead end.
  useEffect(() => { if (listing.isError && !current && path) setPath(undefined); }, [listing.isError, current, path]);

  const crumbs = current ? breadcrumbs(current.path, current.home) : [];
  // Going to the folder that just failed again retries it instead of doing nothing.
  const go = (next: string | undefined) => { if (next === path) void listing.refetch(); else setPath(next); };
  const waiting = listing.isFetching && current !== undefined && current.path !== path;
  return <>
    <DialogTitle>{title}</DialogTitle>
    <form className="folder-picker-location" onSubmit={(event) => { event.preventDefault(); if (draft.trim()) go(draft.trim()); }}>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Up one folder" title="Up one folder"
        disabled={!current?.parent} onClick={() => current?.parent && go(current.parent)}><ArrowUp aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Home" title="Home"
        onClick={() => go(undefined)}><House aria-hidden="true" /></Button>
      <Input value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Folder location" spellCheck={false}
        className="folder-picker-path" placeholder="~/projects" />
    </form>
    {crumbs.length > 1 ? <nav className="folder-picker-crumbs" aria-label="Folder path">
      {crumbs.map((crumb, index) => <span key={crumb.path} className="folder-picker-crumb">
        {index > 0 ? <ChevronRight aria-hidden="true" /> : null}
        <button type="button" onClick={() => go(crumb.path)} aria-current={index === crumbs.length - 1 ? "location" : undefined}>{crumb.name}</button>
      </span>)}
    </nav> : null}
    <div className="folder-picker-list" role="list" data-loading={listing.isFetching || undefined}>
      {listing.error && path && !listing.isFetching ? <p className="folder-picker-note" data-tone="error" role="alert">{listing.error.message}</p> : null}
      {!current && listing.isPending ? <p className="folder-picker-note">Loading…</p> : null}
      {current && current.folders.length === 0 ? <p className="folder-picker-note">No folders inside.</p> : null}
      {current?.folders.map((folder) => {
        const opening = waiting && folder.path === path;
        return <button key={folder.path} type="button" role="listitem" className="folder-picker-row" data-opening={opening || undefined}
          onClick={() => go(folder.path)}>
          <Folder aria-hidden="true" /><span>{folder.name}</span>
          {opening ? <LoaderCircle aria-label="Opening" className="folder-picker-spinner" /> : <ChevronRight aria-hidden="true" className="folder-picker-chevron" />}
        </button>;
      })}
      {current?.truncated ? <p className="folder-picker-note">Showing the first {current.folders.length} folders. Type a path to go further.</p> : null}
    </div>
    <DialogFooter>
      <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      <Button type="button" disabled={!current} onClick={() => current && onChoose(current.path)}>
        {chooseLabel} {current ? `“${lastSegment(current.path)}”` : ""}
      </Button>
    </DialogFooter>
  </>;
}

function tildePath(path: string, home: string): string {
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function lastSegment(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function breadcrumbs(path: string, home: string): { name: string; path: string }[] {
  const inHome = path === home || path.startsWith(`${home}/`);
  const root = inHome ? home : "/";
  const rest = path.slice(root.length).split("/").filter(Boolean);
  const crumbs = [{ name: inHome ? "Home" : "/", path: root }];
  let built = root === "/" ? "" : root;
  for (const part of rest) {
    built = `${built}/${part}`;
    crumbs.push({ name: part, path: built });
  }
  return crumbs;
}
