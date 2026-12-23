import { useEffect, useEffectEvent, useRef } from "react";

import { MessageScrollerItem, useMessageScroller } from "./ui/message-scroller.js";

export const UNREAD_DIVIDER_ID = "unread-divider";
const SETTLE_MS = 2000;
const RELEASE_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** Marks where unread replies start, and brings it into view when it first appears. */
export function UnreadDivider({ count }: { count: number }) {
  const { scrollToMessage } = useMessageScroller();
  const ref = useRef<HTMLDivElement>(null);
  const align = useEffectEvent(() => {
    scrollToMessage(UNREAD_DIVIDER_ID, { align: "start", scrollMargin: 16 });
  });
  // A passive effect runs after the scroller's initial jump to the end, so this one wins.
  useEffect(() => {
    align();
    const viewport = ref.current?.closest<HTMLElement>('[data-slot="message-scroller-viewport"]');
    const content = ref.current?.closest<HTMLElement>('[data-slot="message-scroller-content"]');
    if (!viewport || !content || typeof ResizeObserver === "undefined") return;
    // Earlier rows take their real height only once they near the screen, which moves the
    // divider. Hold it in place while they settle, until the user scrolls.
    const observer = new ResizeObserver(() => align());
    observer.observe(content);
    const release = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      for (const name of RELEASE_EVENTS) viewport.removeEventListener(name, release);
    };
    const timer = window.setTimeout(release, SETTLE_MS);
    for (const name of RELEASE_EVENTS) viewport.addEventListener(name, release, { passive: true });
    return release;
  }, []);
  return (
    <MessageScrollerItem messageId={UNREAD_DIVIDER_ID} scrollAnchor={false}>
      <div ref={ref} className="unread-divider" role="separator" aria-label={`${count} new ${count === 1 ? "reply" : "replies"}`}
        data-semantic-id="unread-divider" data-testid="unread-divider">
        <span>{`${count} new`}</span>
      </div>
    </MessageScrollerItem>
  );
}
