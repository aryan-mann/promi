import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Activity, Focus, ListTree } from "lucide-react";
import type { SidebarView } from "../project-navigation.js";

const STORAGE_KEY = "promi-sidebar-view";
const choices = [
  { value: "default", label: "Default", hint: "Group by project and chat", Icon: ListTree },
  { value: "activity", label: "Activity", hint: "Needs attention, working, then most recent", Icon: Activity },
  { value: "focus", label: "Focus", hint: "Activity from the last 6 hours, or 24 hours if empty", Icon: Focus },
] as const;

export function readSidebarView(): SidebarView {
  const stored = localStorage.getItem(STORAGE_KEY);
  return choices.find(choice => choice.value === stored)?.value ??
    (localStorage.getItem("promi-recent-chats-only") === "true" ? "focus" : "default");
}

export function saveSidebarView(value: SidebarView) {
  localStorage.setItem(STORAGE_KEY, value);
}

export function SidebarViewPicker({ value, onChange }: { value: SidebarView; onChange(value: SidebarView): void }) {
  return (
    <RadioGroup<SidebarView> className="sidebar-view-picker" aria-label="Chat view" data-semantic-id="chat-view-picker"
      value={value} onValueChange={onChange}>
      {choices.map(({ value, label, hint, Icon }) => (
        <Radio.Root key={value} value={value} aria-label={label} title={`${label} · ${hint}`}>
          <Icon aria-hidden="true" size={17} strokeWidth={1.8} />
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
