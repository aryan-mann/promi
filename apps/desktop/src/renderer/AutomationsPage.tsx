import { AutomationEditor } from "./components/AutomationEditor.js";

interface AutomationsPageProps {
  onOpenChat: (sessionId: string) => void;
}

export function AutomationsPage({ onOpenChat }: AutomationsPageProps) {
  return (
    <main className="automations-page" data-semantic-id="automations-page">
      <AutomationEditor onOpenChat={onOpenChat} />
    </main>
  );
}
