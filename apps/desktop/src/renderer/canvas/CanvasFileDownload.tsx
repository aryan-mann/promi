import { fetchSessionFileDownload } from "@promi/client";
import { Download } from "lucide-react";
import { useState } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { DropdownMenuItem } from "../components/ui/dropdown-menu.js";
import { toast } from "../components/ui/toast.js";
import { useCanvas } from "./actions.js";

export function CanvasFileDownload({ name, path, presentation = "button" }: { name: string; path: string; presentation?: "button" | "menu" }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const [downloading, setDownloading] = useState(false);

  const download = async (): Promise<void> => {
    if (!connection || downloading) return;
    setDownloading(true);
    try {
      const blob = await fetchSessionFileDownload(connection, sessionId, path);
      saveBlob(blob, name);
    } catch (error) {
      toast.add({
        title: "Could not download file",
        description: error instanceof Error ? error.message : "The file is unavailable",
        type: "error",
        timeout: 3_000,
      });
    } finally {
      setDownloading(false);
    }
  };

  if (presentation === "menu") return (
    <DropdownMenuItem disabled={!connection || downloading} onClick={() => void download()}>
      <Download aria-hidden="true" /> Download file
    </DropdownMenuItem>
  );

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={`Download ${name}`}
      title="Download file"
      disabled={!connection || downloading}
      onClick={() => void download()}
    >
      <Download aria-hidden="true" />
    </Button>
  );
}

function saveBlob(blob: Blob, name: string): void {
  const source = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = source;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(source), 0);
}
