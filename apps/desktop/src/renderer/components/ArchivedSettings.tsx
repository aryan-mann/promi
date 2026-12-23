import { Search } from "lucide-react";
import { useState } from "react";
import { ArchivedChatSettings } from "./ArchivedChatSettings.js";
import { ArchivedProjects } from "./ArchivedProjects.js";
import { SettingsSection } from "./SettingsSection.js";
import { Input } from "./ui/input.js";

export function ArchivedSettings({ onRestore, onDelete }: { onRestore(id: string): void; onDelete(id: string): void }) {
  const [search, setSearch] = useState("");
  const [chatPage, setChatPage] = useState(0);
  const [projectPage, setProjectPage] = useState(0);
  const filter = search.trim().toLocaleLowerCase();
  return <>
    <div className="archive-search" role="search" aria-label="Chat and project archive">
      <Search aria-hidden="true" />
      <Input type="search" aria-label="Search archived chats and projects" placeholder="Search archived chats and projects…" value={search}
        onChange={event => {
          const next = event.target.value;
          setSearch(next);
          if (next.trim().toLocaleLowerCase() !== filter) { setChatPage(0); setProjectPage(0); }
        }} />
    </div>
    <SettingsSection title="Archived chats">
      <ArchivedChatSettings onRestore={onRestore} onDelete={onDelete} paging={{ filter, requestedPage: chatPage, onPageChange: setChatPage }} />
    </SettingsSection>
    <SettingsSection title="Archived projects">
      <ArchivedProjects paging={{ filter, requestedPage: projectPage, onPageChange: setProjectPage }} />
    </SettingsSection>
  </>;
}
