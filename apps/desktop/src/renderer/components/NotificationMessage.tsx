import { AppRoute } from "../../../scripts/app-routes.mjs";
import type { NotificationTranscriptItem } from "@promi/protocol";
import { Link } from "@tanstack/react-router";
import { Activity, ArrowUpRight, BellRing, ChevronDown, CircleAlert, CircleCheck, CircleMinus, Clock3, CornerDownRight, Info, MessageSquare, Play } from "lucide-react";
import { useId, useState } from "react";

import { CardFaces } from "./CardFaces.js";
import { PluginInstallCard } from "./PluginInstallCard.js";
import { useSettingsNavigation } from "./SettingsNavigation.js";
import { Button } from "./ui/button.js";
import { isNotificationCollapsed, rememberNotificationCollapsed } from "../notification-collapse.js";

// Presentation only: retain the original title, disclosure preference and public summary.
const rebuildNotices = new Map([
  ["Rebuild complete", { label: "App update", Icon: CircleCheck, tone: "success" }],
  ["Rebuild failed", { label: "App update", Icon: CircleAlert, tone: "error" }],
  ["Rebuild cancelled", { label: "App update", Icon: CircleMinus, tone: "quiet" }],
  ["Rebuild result unavailable", { label: "App update", Icon: Info, tone: "attention" }],
]);

export function NotificationMessage({ notification, currentChatId }: { notification: NotificationTranscriptItem; currentChatId?: string }) {
  const contentId = useId();
  const hostNote = notification.source.chatId === currentChatId && notification.source.title === "Promi"
    && !notification.source.automation && !notification.notificationKind && !notification.urgent && !notification.project && !notification.parent;
  const rebuild = hostNote ? rebuildNotices.get(notification.title) : undefined;
  const [collapsed, setCollapsed] = useState(() => isNotificationCollapsed(notification.id, !rebuild));
  const event = (notification.project ?? notification.parent)?.event;
  const scheduled = notification.notificationKind === "scheduled-return";
  const automationStart = notification.notificationKind === "automation-start";
  const handoff = notification.notificationKind === "handoff";
  const sourceChat = !scheduled && !automationStart && notification.source.chatId !== currentChatId ? notification.source.chatId : undefined;
  const sourceName = sourceChat ? notification.source.automation?.name ?? notification.source.title : undefined;
  const urgent = notification.urgent === true;
  const signal = urgent ? { label: "Urgent", Icon: BellRing, tone: "attention" }
    : event === "blocker" ? { label: "Blocked", Icon: CircleAlert, tone: "attention" }
    : event === "ready" ? { label: "Ready for review", Icon: CornerDownRight, tone: "quiet" }
    : event === "completion" ? { label: "Completed", Icon: CircleCheck, tone: "success" }
    : scheduled ? { label: "Scheduled return", Icon: Clock3, tone: "quiet" }
    : automationStart ? { label: "Automation started", Icon: Play, tone: "quiet" }
    : handoff ? { label: "Handoff", Icon: CornerDownRight, tone: "quiet" }
    : event === "progress" ? { label: "Progress", Icon: Activity, tone: "quiet" }
    : event === "info" ? { label: "Info", Icon: Info, tone: "quiet" }
    : rebuild ? rebuild
    : sourceChat ? { label: "Chat update", Icon: MessageSquare, tone: "quiet" }
    : { label: "Chat notice", Icon: Info, tone: "quiet" };
  // Only explicit human copy is presentable, including when cached legacy rows carry a payload.
  const note = scheduled ? undefined : notification.summary?.trim();
  const canExpand = !scheduled && (!!note || !!sourceChat);
  const expanded = canExpand && !collapsed;
  const toggle = (): void => {
    const next = !collapsed;
    setCollapsed(next);
    rememberNotificationCollapsed(notification.id, next);
  };
  const summary = (
    <>
      <signal.Icon className="notification-message-icon" aria-hidden="true" />
      <span className="notification-message-text">
        <span className="notification-message-subject">
          {notification.title !== signal.label ? <span className="sr-only">{signal.label}: </span> : null}
          {notification.title}
        </span>
      </span>
    </>
  );

  const time = <time dateTime={new Date(notification.timestamp).toISOString()}>{notificationTime.format(notification.timestamp)}</time>;
  if (rebuild) return <article className="notification-message lifecycle-result" data-tone={rebuild.tone} data-semantic-id="chat-notification">
    <CardFaces label={notification.title} details={<><strong>Promi · App update</strong>{time}{note && <p>{note}</p>}</>}>
      <div className="notification-message-heading">{summary}</div>
      {note && <p className="notification-message-summary">{note}</p>}
      {rebuild.tone === "error" && <ReviewUpdate />}
    </CardFaces>
  </article>;
  const applying = hostNote && notification.notificationId?.length === 64 && notification.title.startsWith("Applying ");
  if (hostNote && (applying || notification.pluginProgressId)) {
    const ready = / (is on|is off|is back on|switched versions|key approved|settings updated)$/u.test(notification.title);
    return <div className="chat-plugin-change" data-semantic-id="chat-notification">
      <PluginInstallCard title={notification.title} phase={applying ? "pending" : ready ? "ready" : "error"}
        details={<><strong>Promi · Plugin change</strong>{time}{note && <p>{note}</p>}</>}>
        {applying ? "Waiting for a safe moment to apply the change." : note}
      </PluginInstallCard>
    </div>;
  }

  return (
    <article
      className="notification-message"
      data-semantic-id={urgent ? "chat-model-message" : "chat-notification"}
      data-notification-kind={notification.notificationKind}
      data-notification-event={event}
      data-tone={signal?.tone}
    >
      <div className="notification-message-row">
        {canExpand ? (
          <button type="button" className="notification-message-heading" aria-expanded={expanded} aria-controls={contentId} onClick={toggle}>
            {summary}
            <ChevronDown className="notification-message-chevron" aria-hidden="true" />
          </button>
        ) : <span className="notification-message-heading">{summary}</span>}
        {sourceChat ? (
          <Link to={AppRoute.Chat} search={{ chat: sourceChat }} className="notification-message-source"
            aria-label={`Open source chat: ${sourceName}`} title={`Open ${sourceName}`}>
            <span>{handoff ? "From " : ""}{sourceName}</span><ArrowUpRight aria-hidden="true" />
          </Link>
        ) : null}
      </div>
      {canExpand ? <div id={contentId} hidden={!expanded} className="notification-message-content">
        {expanded ? <>
          {note ? <p className="notification-message-summary">{note}</p> : null}
          <footer className="notification-message-meta">
            {sourceChat ? <Link to={AppRoute.Chat} search={{ chat: sourceChat }}>
              Open {sourceName}<ArrowUpRight aria-hidden="true" />
            </Link> : null}
            <time dateTime={new Date(notification.timestamp).toISOString()}>{notificationTime.format(notification.timestamp)}</time>
          </footer>
        </> : null}
      </div> : null}
    </article>
  );
}

const notificationTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

// A failed job is not authority to retry it. Maintenance prepares a fresh, generation-bound confirmation.
function ReviewUpdate() {
  const { openSettings } = useSettingsNavigation();
  return <Button type="button" size="sm" variant="outline" onClick={() => openSettings("maintenance")}>Review update</Button>;
}
