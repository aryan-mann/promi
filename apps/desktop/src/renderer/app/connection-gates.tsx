import { useEffect, useState, type ReactNode } from "react";

import { ComposerRecovery } from "../components/ComposerRecovery.js";
import { SupervisorRecoveryLink } from "../components/LifecycleSettings.js";
import { RefreshRequiredBanner } from "../components/RefreshRequiredBanner.js";
import { Button } from "../components/ui/button.js";

/** Kept in step with the `.boot` transition so the cover leaves once it is invisible. */
const BOOT_FADE_MS = 260;

/** The startup cover: it fades once meaningful content is ready, then leaves the page. */
export function BootCover({ done }: { done: boolean }) {
  const [booting, setBooting] = useState(true);
  // Hold the cover for one fade, then drop it entirely.
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setBooting(false), BOOT_FADE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  if (!booting) return null;
  return (
    <div
      className={done ? "boot leaving" : "boot"}
      aria-hidden={done}
    >
      <div className="initial-boot" aria-hidden="true"><div className="initial-boot-orb" /></div>
    </div>
  );
}

/** Shown in place of the workspace when Promi could not load anything to show. */
export function WorkspaceRecovery({ refreshRequired }: { refreshRequired: boolean }) {
  return (
    <section className="flex h-full flex-col items-center justify-center gap-4 p-6" aria-label="Promi recovery">
      <p role="alert">{refreshRequired ? "An update is ready." : "Couldn’t open Promi."}</p>
      {refreshRequired ? <RefreshRequiredBanner /> : <SupervisorRecoveryLink />}
    </section>
  );
}

interface ComposerRecoveryState {
  refreshRequired: boolean;
  reconnecting: boolean;
  failedChatId: string | undefined;
  modelMissing: boolean;
  modelSetupNeeded: boolean;
  onRetryConnection(): void;
  onRetryChat(chatId: string): void;
  onOpenModelSetup(): void;
}

/** What replaces the composer when sending is impossible, or `null` when it is usable. */
export function composerRecoveryFor({
  refreshRequired,
  reconnecting,
  failedChatId,
  modelMissing,
  modelSetupNeeded,
  onRetryConnection,
  onRetryChat,
  onOpenModelSetup,
}: ComposerRecoveryState): ReactNode {
  return refreshRequired ? <RefreshRequiredBanner />
    : reconnecting ? <ComposerRecovery message="Reconnecting to Promi…">
      <Button type="button" variant="outline" size="sm" onClick={onRetryConnection}>Retry</Button>
    </ComposerRecovery>
    : failedChatId ? <ComposerRecovery message="Couldn’t open this chat.">
      <Button type="button" variant="outline" size="sm" onClick={() => onRetryChat(failedChatId)}>Retry</Button>
    </ComposerRecovery>
    : modelMissing && !modelSetupNeeded ? <ComposerRecovery message="Connect a model to send messages.">
      <Button type="button" variant="outline" size="sm" onClick={onOpenModelSetup}>Connect a model</Button>
    </ComposerRecovery> : null;
}
