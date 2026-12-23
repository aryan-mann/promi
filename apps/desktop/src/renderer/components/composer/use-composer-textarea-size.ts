import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

/** How tall the field may grow before it starts scrolling instead. */
const MAX_LINES = 3;
/**
 * Phones keep every control in the bar under the field, so the text may grow to this share of
 * the screen instead (never less than the desktop limit).
 */
const MOBILE_MAX_SCREEN_SHARE = 0.4;

export function useComposerTextareaSize(
  textarea: RefObject<HTMLTextAreaElement | null>,
  text: string,
  textRef: RefObject<string>,
  mobile: boolean,
  actionBusy: boolean,
): void {
  /*
   * Grow with the content, up to three lines (on phones, a share of the screen), then scroll.
   *
   * Overflow is set here rather than in CSS because `auto` leaves a permanent scrollbar in
   * a field sized to its own content: a fractional line height rounds the height down by a
   * fraction of a pixel, which counts as overflowing. The bar should appear only once there
   * is genuinely more text than the field can show.
   */
  const textareaLayoutRef = useRef<{
    element: HTMLTextAreaElement;
    lineHeight: number;
    fontSize: number;
    innerWidth: number;
    singleLineHeight: number;
    limit: number;
    lastHeight: number;
    lastOverflowY: "auto" | "hidden";
    lastContentHeight: number;
    lastText: string;
  }>(undefined);

  const resizeTextarea = useCallback((element: HTMLTextAreaElement, value: string, forceMeasure: boolean) => {
    let layout = textareaLayoutRef.current;
    if (!layout || layout.element !== element || forceMeasure) {
      const styles = getComputedStyle(element);
      const lineHeight = Number.parseFloat(styles.lineHeight) || 20;
      const fontSize = Number.parseFloat(styles.fontSize) || 14;
      const paddingY = (Number.parseFloat(styles.paddingTop) || 0) + (Number.parseFloat(styles.paddingBottom) || 0);
      const paddingX = (Number.parseFloat(styles.paddingLeft) || 0) + (Number.parseFloat(styles.paddingRight) || 0);
      const innerWidth = Math.max(0, element.clientWidth - paddingX);
      const maxLines = mobile ? Math.max(MAX_LINES, Math.floor((window.innerHeight * MOBILE_MAX_SCREEN_SHARE) / lineHeight)) : MAX_LINES;
      const limit = Math.ceil(lineHeight * maxLines + paddingY);
      element.style.height = "auto";
      const content = Math.ceil(element.scrollHeight);
      const singleLineHeight = value.length === 0 ? content : Math.min(Math.ceil(lineHeight + paddingY), limit);
      const nextHeight = Math.min(content, limit);
      const nextOverflowY: "auto" | "hidden" = content > limit ? "auto" : "hidden";
      element.style.height = `${nextHeight}px`;
      element.style.overflowY = nextOverflowY;
      textareaLayoutRef.current = {
        element,
        lineHeight,
        fontSize,
        innerWidth,
        singleLineHeight,
        limit,
        lastHeight: nextHeight,
        lastOverflowY: nextOverflowY,
        lastContentHeight: content,
        lastText: value,
      };
      return;
    }

    if (value.length === 0) {
      if (layout.lastHeight !== layout.singleLineHeight) {
        element.style.height = `${layout.singleLineHeight}px`;
        layout.lastHeight = layout.singleLineHeight;
      }
      if (layout.lastOverflowY !== "hidden") {
        element.style.overflowY = "hidden";
        layout.lastOverflowY = "hidden";
      }
      layout.lastContentHeight = layout.singleLineHeight;
      layout.lastText = value;
      return;
    }

    // Fast path: short single-line input cannot wrap, so skip layout reads/writes entirely.
    if (
      layout.lastHeight === layout.singleLineHeight &&
      layout.innerWidth > 0 &&
      !value.includes("\n") &&
      value.length * layout.fontSize * 1.5 < layout.innerWidth
    ) {
      layout.lastText = value;
      return;
    }

    const strictlyAppended = value.length >= layout.lastText.length && value.startsWith(layout.lastText);

    // Fast path: already overflowing past MAX_LINES and only appending text cannot shrink below limit.
    if (
      strictlyAppended &&
      layout.lastHeight === layout.limit &&
      layout.lastOverflowY === "auto" &&
      layout.lastContentHeight > layout.limit
    ) {
      layout.lastText = value;
      return;
    }

    // Only reset height to "auto" when content may have shrunk from a multi-line height.
    const mayShrink = layout.lastHeight > layout.singleLineHeight && !strictlyAppended;
    if (mayShrink) element.style.height = "auto";

    const content = Math.ceil(element.scrollHeight);
    const nextHeight = Math.min(content, layout.limit);
    const nextOverflowY: "auto" | "hidden" = content > layout.limit ? "auto" : "hidden";
    if (mayShrink || nextHeight !== layout.lastHeight) {
      element.style.height = `${nextHeight}px`;
      layout.lastHeight = nextHeight;
    }
    if (nextOverflowY !== layout.lastOverflowY) {
      element.style.overflowY = nextOverflowY;
      layout.lastOverflowY = nextOverflowY;
    }
    layout.lastContentHeight = content;
    layout.lastText = value;
  }, [mobile]);

  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    resizeTextarea(element, text, false);
  }, [textarea, text, mobile, actionBusy, resizeTextarea]);

  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let observedWidth = element.clientWidth;
    const observer = new ResizeObserver(() => {
      const nextWidth = element.clientWidth;
      if (nextWidth === observedWidth) return;
      observedWidth = nextWidth;
      resizeTextarea(element, textRef.current, true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [textarea, textRef, mobile, actionBusy, resizeTextarea]);
}
