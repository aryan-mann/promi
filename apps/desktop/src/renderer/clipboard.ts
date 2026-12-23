import { toast } from "./components/ui/toast.js";

export async function copyText(text: string, failureMessage = "Clipboard access is unavailable"): Promise<void> {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Electron and older browser contexts may expose Clipboard without granting writes.
    }
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand("copy")) throw new Error(failureMessage);
  } finally {
    field.remove();
  }
}

export async function copyFilePath(path: string): Promise<void> {
  try {
    await copyText(path);
    toast.add({
      title: "Path copied",
      description: path,
      type: "success",
      timeout: 1_800,
    });
  } catch (error) {
    toast.add({
      title: "Could not copy path",
      description: error instanceof Error ? error.message : "Clipboard access is unavailable",
      type: "error",
      timeout: 3_000,
    });
  }
}
