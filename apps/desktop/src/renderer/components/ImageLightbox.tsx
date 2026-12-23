import { ChevronLeft, ChevronRight, PanelRight, X } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ImgHTMLAttributes,
  type KeyboardEvent,
} from "react";
import { createRoot, type Root } from "react-dom/client";

import { Button } from "./ui/button.js";

/**
 * A full-window image viewer for chat images. Any image rendered through {@link LightboxImage}
 * opens it; the viewer steps through every lightbox image currently in the same transcript, in
 * reading order. It owns one detached React root so it needs no provider in the app tree.
 */

const IMAGE_SELECTOR = "img[data-lightbox-image]";
const canvasActions = new WeakMap<HTMLImageElement, () => void>();

interface LightboxItem {
  readonly element: HTMLImageElement;
  readonly src: string;
  readonly alt: string;
  readonly caption?: string;
  readonly width: number;
  readonly height: number;
  readonly openInCanvas?: () => void;
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let openSequence = 0;
let activeOpenId = 0;

/** Tear down any open lightbox and its detached host immediately. */
export function closeImageLightbox(): void {
  activeOpenId += 1;
  const existingRoot = root;
  const existingHost = host;
  root = undefined;
  host = undefined;
  existingRoot?.unmount();
  existingHost?.remove();
}

/** A centered, clickable chat image that opens the lightbox. */
export function LightboxImage({
  onOpenInCanvas,
  caption,
  className,
  alt = "",
  ...imageProps
}: ImgHTMLAttributes<HTMLImageElement> & {
  /** Offered as "Open in canvas" inside the viewer. */
  readonly onOpenInCanvas?: () => void;
  /** Shown under the image in the viewer; defaults to the alt text. */
  readonly caption?: string;
}) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const element = image.current;
    if (!element) return;
    if (onOpenInCanvas) canvasActions.set(element, onOpenInCanvas);
    else canvasActions.delete(element);
  }, [onOpenInCanvas]);
  return (
    <Button
      unstyled
      type="button"
      className="lightbox-trigger"
      aria-label={alt ? `Open image: ${alt}` : "Open image"}
      title="Open full size"
      onClick={() => {
        if (image.current) openImageLightbox(image.current);
      }}
    >
      <img
        {...imageProps}
        ref={image}
        alt={alt}
        className={className}
        data-lightbox-image=""
        data-lightbox-caption={caption}
      />
    </Button>
  );
}

/** Open the viewer on this image, with every other loaded lightbox image in its transcript. */
export function openImageLightbox(trigger: HTMLImageElement): void {
  const scope = trigger.closest(".transcript-viewport") ?? trigger.ownerDocument;
  const items = [...scope.querySelectorAll<HTMLImageElement>(IMAGE_SELECTOR)]
    .filter((element) => element === trigger || (element.complete && element.naturalWidth > 0))
    .map((element): LightboxItem => ({
      element,
      src: element.currentSrc || element.src,
      alt: element.alt,
      caption: element.dataset.lightboxCaption || undefined,
      width: element.naturalWidth,
      height: element.naturalHeight,
      openInCanvas: canvasActions.get(element),
    }));
  if (items.length === 0) return;
  const start = Math.max(0, items.findIndex((item) => item.element === trigger));
  // An image inside a modal window (Ask Promi within Settings) opens inside that window, so the
  // window's own focus trap and dismissal treat the viewer as its content: clicking it never closes
  // the window, Escape closes only the viewer, and focus never leaves the window.
  const container = trigger.closest<HTMLElement>('[data-slot="dialog-content"]') ?? document.body;
  const openId = ++activeOpenId;
  if (!host || !host.isConnected || host.parentElement !== container) {
    const previousRoot = root;
    const previousHost = host;
    root = undefined;
    host = undefined;
    previousRoot?.unmount();
    previousHost?.remove();
    host = document.createElement("div");
    host.className = "image-lightbox-host";
    container.append(host);
    root = createRoot(host);
  }
  const activeRoot = root;
  if (!activeRoot) return;
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  activeRoot.render(
    <ImageLightbox
      key={++openSequence}
      items={items}
      start={start}
      onClosed={() => {
        if (activeOpenId !== openId || root !== activeRoot) return;
        activeRoot.render(null);
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      }}
    />,
  );
}

const OPEN_MS = 280;
const STEP_MS = 200;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Transform that places `to` exactly over `from`, for zooming between the thumbnail and the stage. */
function zoomFrom(from: DOMRect, to: DOMRect): string {
  if (to.width <= 0 || to.height <= 0) return "none";
  const scale = Math.min(from.width / to.width, from.height / to.height);
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  return `translate(${dx}px, ${dy}px) scale(${scale})`;
}

/** Scale small images up to fill the window (at most 2.5x, so they stay sharp enough), keeping aspect. */
function fitToWindow(item: LightboxItem): CSSProperties | undefined {
  if (!item.width || !item.height) return undefined;
  return {
    "--lightbox-ratio": item.width / item.height,
    "--lightbox-max-width": `${Math.round(item.width * 2.5)}px`,
  } as CSSProperties;
}

function visibleRect(element: HTMLElement): DOMRect | undefined {
  if (!element.isConnected) return undefined;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.bottom < 0 || rect.top > window.innerHeight) return undefined;
  return rect;
}

function safeAnimate(
  element: HTMLElement | null,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation | undefined {
  if (!element || typeof element.animate !== "function") return undefined;
  return element.animate(keyframes, options);
}

function ImageLightbox({
  items,
  start,
  onClosed,
}: {
  readonly items: readonly LightboxItem[];
  readonly start: number;
  onClosed(): void;
}) {
  const [index, setIndex] = useState(start);
  const [closing, setClosing] = useState(false);
  const step = useRef(0);
  const mounted = useRef(true);
  const activeAnimations = useRef<Animation[]>([]);
  const image = useRef<HTMLImageElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const item = items[index];
  const count = items.length;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const animation of activeAnimations.current) {
        animation.cancel();
      }
      activeAnimations.current = [];
    };
  }, []);

  // Zoom out of the thumbnail on open.
  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    if (reducedMotion()) return;
    safeAnimate(backdrop.current, [{ opacity: 0 }, { opacity: 1 }], { duration: OPEN_MS, easing: "ease-out" });
    const target = image.current;
    const from = items[start] && visibleRect(items[start].element);
    if (!target || !from) return;
    const run = () => {
      if (!mounted.current) return;
      safeAnimate(
        target,
        [{ transform: zoomFrom(from, target.getBoundingClientRect()), opacity: 0.6 }, { transform: "none", opacity: 1 }],
        { duration: OPEN_MS, easing: EASE },
      );
    };
    if (target.complete && target.naturalWidth > 0) {
      run();
      return;
    }
    target.addEventListener("load", run, { once: true });
    return () => target.removeEventListener("load", run);
  }, [items, start]);

  // Slide between images.
  useLayoutEffect(() => {
    const direction = step.current;
    if (!direction || reducedMotion()) return;
    safeAnimate(
      image.current,
      [{ transform: `translateX(${direction * 32}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: STEP_MS, easing: EASE },
    );
  }, [index]);

  const go = (direction: 1 | -1) => {
    if (count < 2) return;
    step.current = direction;
    setIndex((current) => (current + direction + count) % count);
  };

  const close = () => {
    if (closing) return;
    setClosing(true);
    const target = image.current;
    if (reducedMotion() || !target || typeof target.animate !== "function") {
      onClosed();
      return;
    }
    const to = item && visibleRect(item.element);
    const animations = [
      safeAnimate(backdrop.current, [{ opacity: 1 }, { opacity: 0 }], { duration: OPEN_MS - 40, easing: "ease-in", fill: "forwards" }),
      safeAnimate(
        target,
        to
          ? [{ transform: "none", opacity: 1 }, { transform: zoomFrom(to, target.getBoundingClientRect()), opacity: 0.4 }]
          : [{ transform: "none", opacity: 1 }, { transform: "scale(0.94)", opacity: 0 }],
        { duration: OPEN_MS - 40, easing: EASE, fill: "forwards" },
      ),
    ].filter((animation): animation is Animation => animation !== undefined);
    if (animations.length === 0) {
      onClosed();
      return;
    }
    activeAnimations.current = animations;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (mounted.current) onClosed();
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if (event.key === "Tab") {
      // Keep focus inside the viewer.
      const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  if (!item) return null;
  const caption = item.caption ?? item.alt;
  return (
    <div
      ref={dialog}
      className={closing ? "image-lightbox closing" : "image-lightbox"}
      role="dialog"
      aria-modal="true"
      aria-label={caption ? `Image: ${caption}` : "Image viewer"}
      onKeyDown={onKeyDown}
    >
      <div ref={backdrop} className="image-lightbox-backdrop" aria-hidden="true" />
      <div
        className="image-lightbox-stage"
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <figure className="image-lightbox-figure">
          <img ref={image} key={item.src} src={item.src} alt={item.alt} draggable={false} style={fitToWindow(item)} />
          {caption || count > 1 ? (
            <figcaption>
              {caption ? <span className="image-lightbox-caption">{caption}</span> : null}
              {count > 1 ? <span className="image-lightbox-count">{index + 1} of {count}</span> : null}
            </figcaption>
          ) : null}
        </figure>
      </div>
      <div className="image-lightbox-toolbar">
        {item.openInCanvas ? (
          <Button
            unstyled
            type="button"
            className="image-lightbox-button"
            aria-label="Open in canvas"
            title="Open in canvas"
            onClick={() => {
              item.openInCanvas?.();
              close();
            }}
          >
            <PanelRight aria-hidden="true" />
          </Button>
        ) : null}
        <Button unstyled ref={closeButton} type="button" className="image-lightbox-button" aria-label="Close" title="Close (Esc)" onClick={close}>
          <X aria-hidden="true" />
        </Button>
      </div>
      {count > 1 ? (
        <>
          <Button unstyled type="button" className="image-lightbox-button image-lightbox-nav previous" aria-label="Previous image" title="Previous (←)" onClick={() => go(-1)}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button unstyled type="button" className="image-lightbox-button image-lightbox-nav next" aria-label="Next image" title="Next (→)" onClick={() => go(1)}>
            <ChevronRight aria-hidden="true" />
          </Button>
        </>
      ) : null}
    </div>
  );
}
