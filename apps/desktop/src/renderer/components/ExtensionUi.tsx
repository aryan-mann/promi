import type { CoreStateEnvelope, Diagnostic, ExtensionUiNotification } from "@promi/protocol";
import { Plug } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { activityStateOptions, useCoreConnection } from "../app-state-query.js";
import { useSettingsNavigation } from "./SettingsNavigation.js";
import { TerminalText } from "./TerminalText.js";
import { DeferredWaitsDialog } from "./DeferredWaitsDialog.js";
import { ComposerChip } from "./ComposerChip.js";
import { DEFAULT_TOAST_TIMEOUT_MS, Toaster, toast } from "./ui/toast.js";

const selectExtensionUi = (
  envelope: Extract<CoreStateEnvelope, { section: "activity" }>,
) => envelope.state.extensionUi;

const selectComposerUi = (
  envelope: Extract<CoreStateEnvelope, { section: "activity" }>,
) => ({
  extensionUi: envelope.state.extensionUi,
  deferredWaits: envelope.state.deferredWaits,
});

export function ExtensionUiNotifications({
  sessionId,
  diagnostics = [],
}: {
  sessionId: string | undefined;
  diagnostics?: readonly Diagnostic[];
}) {
  return (
    <Toaster>
      <NotificationBridge sessionId={sessionId} />
      <DiagnosticBridge diagnostics={diagnostics} />
    </Toaster>
  );
}

const DIAGNOSTIC_TOAST_TIMEOUT_MS = 12_000;
const MAX_DIAGNOSTIC_TOASTS = 3;

/**
 * Which core errors to show now: those recorded after `seenAt`, one per distinct message, newest
 * last, at most `limit`. The rest are summarized so a burst does not bury the screen.
 */
export function pendingDiagnosticToasts(
  diagnostics: readonly Diagnostic[],
  seenAt: number,
  limit = MAX_DIAGNOSTIC_TOASTS,
): { show: Diagnostic[]; more: number; latestAt: number } {
  let latestAt = seenAt;
  const distinct = new Map<string, Diagnostic>();
  for (const diagnostic of diagnostics) {
    const at = diagnostic.at ?? 0;
    if (diagnostic.level !== "error" || at <= seenAt) continue;
    latestAt = Math.max(latestAt, at);
    const key = `${diagnostic.source}\u0000${diagnostic.message}`;
    distinct.delete(key);
    distinct.set(key, diagnostic);
  }
  const fresh = [...distinct.values()];
  return { show: fresh.slice(-limit), more: Math.max(0, fresh.length - limit), latestAt };
}

function diagnosticSeenKey(serverId: string | undefined): string {
  return `promi:diagnostics-seen:${serverId ?? "local"}`;
}

function readSeenAt(key: string): number {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** Core problems (plugin setup, extension errors) appear once as app-wide toasts, not sticky bars. */
function DiagnosticBridge({ diagnostics }: { diagnostics: readonly Diagnostic[] }) {
  const connection = useCoreConnection();
  const key = diagnosticSeenKey(connection?.serverId);
  const seenAt = useRef<{ key: string; at: number } | undefined>(undefined);

  useEffect(() => {
    if (seenAt.current?.key !== key) seenAt.current = { key, at: readSeenAt(key) };
    const { show, more, latestAt } = pendingDiagnosticToasts(diagnostics, seenAt.current.at);
    if (latestAt === seenAt.current.at) return;
    seenAt.current = { key, at: latestAt };
    try {
      window.localStorage.setItem(key, String(latestAt));
    } catch {
      // Without storage, problems may show again after a refresh; that is the safe direction.
    }
    for (const diagnostic of show) {
      toast.add({
        title: diagnostic.source === "extension" ? "An extension hit an error" : "Something went wrong",
        description: <TerminalText value={diagnostic.message} />,
        type: "error",
        priority: "high",
        timeout: DIAGNOSTIC_TOAST_TIMEOUT_MS,
      });
    }
    if (more > 0) {
      toast.add({
        title: `${String(more)} more ${more === 1 ? "error" : "errors"}`,
        description: "Only the newest were shown.",
        type: "error",
        priority: "low",
        timeout: DIAGNOSTIC_TOAST_TIMEOUT_MS,
      });
    }
  }, [diagnostics, key]);

  return null;
}

function NotificationBridge({ sessionId }: { sessionId: string | undefined }) {
  const connection = useCoreConnection();
  const { data } = useQuery({
    ...activityStateOptions(connection),
    select: selectExtensionUi,
  });
  const seen = useRef(new Set<string>());
  const displayed = useRef(new Set<string>());

  useEffect(() => {
    const now = Date.now();
    const active = new Map(
      (data?.notifications ?? [])
        .filter((notification) => notification.sessionId === sessionId && notification.expiresAt > now)
        .map((notification) => [notification.id, notification]),
    );

    for (const id of displayed.current) {
      if (active.has(id)) continue;
      toast.close(id);
      displayed.current.delete(id);
    }
    for (const notification of active.values()) {
      if (seen.current.has(notification.id)) continue;
      seen.current.add(notification.id);
      displayed.current.add(notification.id);
      showNotification(notification);
    }
  }, [data?.notifications, sessionId]);

  useEffect(() => () => {
    for (const id of displayed.current) toast.close(id);
    displayed.current.clear();
  }, []);

  return null;
}

function showNotification(notification: ExtensionUiNotification): void {
  toast.add({
    id: notification.id,
    title: notificationTitle(notification.level),
    description: <TerminalText value={notification.message} />,
    type: notification.level,
    priority: notification.level === "error" ? "high" : "low",
    timeout: extensionNotificationTimeout(notification.expiresAt),
  });
}

export function extensionNotificationTimeout(expiresAt: number, now = Date.now()): number {
  return Math.max(1_000, Math.min(DEFAULT_TOAST_TIMEOUT_MS, expiresAt - now));
}

function notificationTitle(level: ExtensionUiNotification["level"]): string {
  if (level === "error") return "Something went wrong";
  if (level === "warning") return "Attention";
  return "Notice";
}

export function extensionStatusText(key: string, text: string): string {
  if (key !== "mcp") return text;

  const message = text.replace(/^🔌\s*MCP:\s*/u, "").replace(/^MCP:\s*/u, "");
  if (/^connecting\b/iu.test(message)) return "Connections · Connecting…";

  const summary = /^(\d+) servers? enabled(?: \((\d+) connected\))?(?: \((\d+) disabled\))?$/u.exec(message);
  if (!summary) return `Connections · ${message}`;

  const enabled = Number(summary[1]);
  const connected = Number(summary[2] ?? 0);
  const disabled = Number(summary[3] ?? 0);
  if (connected === enabled && enabled === 1) return "Connections · Connected";
  if (connected === enabled && enabled > 1) return `Connections · ${connected} connected`;
  if (connected > 0) return `Connections · ${connected} of ${enabled} connected`;
  if (enabled === 0 && disabled > 0) return "Connections · Disabled";
  return "Connections · Not connected";
}

export function ExtensionUiPanels({
  sessionId,
  placement,
}: {
  sessionId: string | undefined;
  placement: "aboveEditor" | "belowEditor";
}) {
  const connection = useCoreConnection();
  const [waitDialogFor, setWaitDialogFor] = useState<string>();
  const { openSettings } = useSettingsNavigation();
  const { data } = useQuery({
    ...activityStateOptions(connection),
    select: selectComposerUi,
  });
  if (!sessionId) return null;

  const widgets = (data?.extensionUi.widgets ?? []).filter(
    (widget) => widget.sessionId === sessionId && widget.placement === placement,
  );
  const statuses = placement === "aboveEditor"
    ? (data?.extensionUi.statuses ?? []).filter((status) =>
        status.sessionId === sessionId)
    : [];
  const deferredWait = placement === "aboveEditor"
    ? data?.deferredWaits[sessionId]
    : undefined;
  const waitDialogOpen = waitDialogFor === sessionId;
  if (widgets.length === 0 && statuses.length === 0 && !deferredWait && !waitDialogOpen) return null;

  return (
    <div className="extension-ui-panels" aria-live="polite">
      {widgets.map((widget) => (
        <div className="extension-ui-widget" key={widget.key}>
          {widget.lines.map((line, index) => <TerminalText value={line} key={index} />)}
        </div>
      ))}
      {statuses.length > 0 || deferredWait ? (
        <div className="extension-ui-statuses">
          {deferredWait ? (
            <DeferredWaitIndicator count={deferredWait.count} nextDueAt={deferredWait.nextDueAt} open={waitDialogOpen} onClick={() => setWaitDialogFor(sessionId)} />
          ) : null}
          {statuses.map((status) => status.key === "mcp" ? (
            <ComposerChip
              icon={Plug}
              key={status.key}
              onClick={() => openSettings("connections")}
              title="Manage connections"
            >
              {extensionStatusText(status.key, status.text)}
            </ComposerChip>
          ) : (
            <ComposerChip as="span" key={status.key}><TerminalText value={extensionStatusText(status.key, status.text)} /></ComposerChip>
          ))}
        </div>
      ) : null}
      <DeferredWaitsDialog sessionId={sessionId} open={waitDialogOpen} onOpenChange={(open) => setWaitDialogFor(open ? sessionId : undefined)} />
    </div>
  );
}

function DeferredWaitIndicator({ count, nextDueAt, open, onClick }: { count: number; nextDueAt: number; open: boolean; onClick(): void }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <ComposerChip
      className="deferred-wait-status"
      tone="accent"
      aria-live="off"
      aria-haspopup="dialog"
      aria-expanded={open}
      data-semantic-id="deferred-wait-status"
      onClick={onClick}
      title={`Manage check-ins · Next return ${new Date(nextDueAt).toLocaleString()}`}
    >
      {deferredWaitStatusText(count, nextDueAt, now)}
    </ComposerChip>
  );
}

export function deferredWaitStatusText(count: number, nextDueAt: number, now: number): string {
  const remainingSeconds = Math.max(0, Math.ceil((nextDueAt - now) / 1_000));
  if (remainingSeconds === 0) return count === 1 ? "Waiting now…" : `${count} waits · next is due`;
  const duration = formatDeferredWaitDuration(remainingSeconds);
  return count === 1 ? `Waiting for ${duration}` : `${count} waits · next in ${duration}`;
}

export function formatDeferredWaitDuration(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds}s`;
  if (totalSeconds < 3_600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }
  if (totalSeconds < 86_400) {
    const hours = Math.floor(totalSeconds / 3_600);
    const minutes = Math.floor((totalSeconds % 3_600) / 60);
    return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  }
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  return hours === 0 ? `${days}d` : `${days}d ${hours}h`;
}
