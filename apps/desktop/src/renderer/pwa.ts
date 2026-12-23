const COMPLETION_NOTIFICATIONS_KEY = "promi-completion-notifications";

interface InstallChoice {
  readonly outcome: "accepted" | "dismissed";
  readonly platform: string;
}

export interface PwaInstallPromptEvent extends Event {
  readonly userChoice: Promise<InstallChoice>;
  prompt(): Promise<void>;
}

declare global {
  interface WindowEventMap {
    beforeinstallprompt: PwaInstallPromptEvent;
  }
}

let pendingInstallPrompt: PwaInstallPromptEvent | undefined;
const installPromptListeners = new Set<() => void>();

export function initializePwa(): void {
  if (!isWebAppEnvironment()) return;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    pendingInstallPrompt = event;
    emitInstallPromptChange();
  });
  window.addEventListener("appinstalled", () => {
    pendingInstallPrompt = undefined;
    emitInstallPromptChange();
  });
  if ("serviceWorker" in navigator) {
    // Root-absolute: from a deep link such as /projects/<id>, "./service-worker.js" would resolve
    // to a page route and come back as HTML.
    void navigator.serviceWorker.register("/service-worker.js", {
      scope: "/",
      updateViaCache: "none",
    }).catch((error: unknown) => {
      console.warn("Promi service worker registration failed", error);
    });
  }
}

export function isWebAppEnvironment(): boolean {
  return location.protocol === "https:" || location.protocol === "http:";
}

export function isStandalonePwa(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches;
}

export function getInstallPrompt(): PwaInstallPromptEvent | undefined {
  return pendingInstallPrompt;
}

export function subscribeInstallPrompt(listener: () => void): () => void {
  installPromptListeners.add(listener);
  return () => installPromptListeners.delete(listener);
}

export async function promptPwaInstall(): Promise<InstallChoice["outcome"] | undefined> {
  const prompt = pendingInstallPrompt;
  if (!prompt) return undefined;
  pendingInstallPrompt = undefined;
  emitInstallPromptChange();
  await prompt.prompt();
  return (await prompt.userChoice).outcome;
}

export function completionNotificationsEnabled(): boolean {
  try {
    return localStorage.getItem(COMPLETION_NOTIFICATIONS_KEY) === "true";
  } catch {
    return false;
  }
}

export function setCompletionNotificationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(COMPLETION_NOTIFICATIONS_KEY, String(enabled));
  } catch {
    // Notification permission remains usable when storage is unavailable, but the opt-in cannot.
  }
}

function emitInstallPromptChange(): void {
  for (const listener of installPromptListeners) listener();
}
