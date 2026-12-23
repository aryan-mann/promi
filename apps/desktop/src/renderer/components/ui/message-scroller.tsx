import * as React from "react"
import { ArrowDownIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

const DEFAULT_EDGE_THRESHOLD = 8
const DEFAULT_PREVIOUS_ITEM_PEEK = 64
const DEFAULT_SCROLL_MARGIN = 0
const PIXEL_EPSILON = 0.5
const AUTOSCROLL_RELEASE_MS = 180
const USER_SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
])

export type MessageScrollerDefaultScrollPosition = "start" | "end" | "last-anchor"
export type MessageScrollerButtonDirection = "start" | "end"
export type MessageScrollerScrollAlign = "start" | "center" | "end" | "nearest"

export interface MessageScrollerScrollOptions {
  align?: MessageScrollerScrollAlign
  behavior?: ScrollBehavior
  scrollMargin?: number
}

export interface MessageScrollerScrollable {
  start: boolean
  end: boolean
}

export interface MessageScrollerVisibilityState {
  currentAnchorId: string | null
  visibleMessageIds: string[]
}

interface ScrollStore<T> {
  getSnapshot(): T
  hasListeners(): boolean
  setSnapshot(next: T): void
  subscribe(listener: () => void, onFirst?: () => void, onEmpty?: () => void): () => void
}

type ScrollMode =
  | "following-bottom"
  | "free-scrolling"
  | "settling-jump"
  | "anchored-to-message"

interface PendingScrollToMessage {
  messageId: string
  options?: MessageScrollerScrollOptions
}

interface PrependAnchor {
  element: HTMLElement
  viewportTop: number
}

interface ScrollerContextValue {
  handleContentChange(): void
  handleResize(): void
  observeVisibility(): void
  pendingDefaultScrollStore: ScrollStore<boolean>
  preserveScrollOnPrependRef: React.RefObject<boolean>
  scrollToEnd(options?: MessageScrollerScrollOptions): boolean
  scrollToMessage(messageId: string, options?: MessageScrollerScrollOptions): boolean
  scrollToStart(options?: MessageScrollerScrollOptions): boolean
  setContentElement(element: HTMLDivElement | null): void
  setRootElement(element: HTMLDivElement | null): void
  setSpacerElement(element: HTMLDivElement | null): void
  setViewportElement(element: HTMLDivElement | null): void
  stateStore: ScrollStore<MessageScrollerScrollable>
  syncAfterScroll(): void
  unobserveVisibility(): void
  userScrollIntent(): void
  viewportRef: React.RefObject<HTMLDivElement | null>
  visibilityStore: ScrollStore<MessageScrollerVisibilityState>
}

type RegisterMessageFn = (
  messageId: string,
  element: HTMLElement | null,
  previous: HTMLElement | null,
) => void

const EMPTY_SCROLLABLE: MessageScrollerScrollable = { start: false, end: false }
const EMPTY_VISIBLE_IDS: string[] = []
const EMPTY_VISIBILITY: MessageScrollerVisibilityState = {
  currentAnchorId: null,
  visibleMessageIds: EMPTY_VISIBLE_IDS,
}

function createStore<T>(
  initial: T,
  equals: (left: T, right: T) => boolean,
): ScrollStore<T> {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    hasListeners: () => listeners.size > 0,
    setSnapshot: (next) => {
      if (equals(snapshot, next)) return
      snapshot = next
      listeners.forEach((listener) => listener())
    },
    subscribe: (listener, onFirst, onEmpty) => {
      const first = listeners.size === 0
      listeners.add(listener)
      if (first) onFirst?.()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) onEmpty?.()
      }
    },
  }
}

function sameScrollable(
  left: MessageScrollerScrollable,
  right: MessageScrollerScrollable,
): boolean {
  return left.start === right.start && left.end === right.end
}

function sameVisibility(
  left: MessageScrollerVisibilityState,
  right: MessageScrollerVisibilityState,
): boolean {
  if (
    left.currentAnchorId !== right.currentAnchorId ||
    left.visibleMessageIds.length !== right.visibleMessageIds.length
  ) {
    return false
  }
  return left.visibleMessageIds.every(
    (id, index) => id === right.visibleMessageIds[index],
  )
}

function parsePx(value: string | null | undefined): number {
  if (!value) return 0
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function readContentPadding(element: HTMLElement | null): { start: number; end: number } {
  if (!element || typeof window === "undefined") return { start: 0, end: 0 }
  const style = window.getComputedStyle(element)
  return {
    start: parsePx(style.paddingBlockStart || style.paddingTop),
    end: parsePx(style.paddingBlockEnd || style.paddingBottom),
  }
}

function readContentGap(element: HTMLElement | null): number {
  if (!element || typeof window === "undefined") return 0
  const style = window.getComputedStyle(element)
  const raw = style.rowGap === "normal" ? style.gap : style.rowGap
  return parsePx(raw)
}

/**
 * O(1) scrollable edge detection using viewport scroll metrics rather than scanning every child
 * with `getBoundingClientRect()`.
 */
export function computeScrollableEdges({
  scrollTop,
  scrollHeight,
  clientHeight,
  spacerHeight,
  scrollEdgeThreshold,
}: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  spacerHeight: number
  scrollEdgeThreshold: number
}): MessageScrollerScrollable {
  const unspacedHeight = Math.max(0, scrollHeight - Math.max(0, spacerHeight))
  return {
    start: scrollTop > scrollEdgeThreshold,
    end: unspacedHeight - scrollTop - clientHeight > scrollEdgeThreshold,
  }
}

/**
 * O(log N) lookup of the first item intersecting the viewport vertically.
 * Relies on direct children being laid out top-to-bottom in document order.
 */
export function findFirstVisibleItem(
  items: readonly HTMLElement[],
  viewportTop: number,
  viewportBottom: number,
): HTMLElement | null {
  let low = 0
  let high = items.length - 1
  let candidateIndex = -1
  while (low <= high) {
    const mid = (low + high) >>> 1
    const element = items[mid]
    if (!element) break
    const rect = element.getBoundingClientRect()
    if (rect.bottom > viewportTop) {
      candidateIndex = mid
      high = mid - 1
    } else {
      low = mid + 1
    }
  }
  if (candidateIndex < 0) return null
  for (let index = candidateIndex; index < items.length; index += 1) {
    const element = items[index]
    if (!element) break
    if (!element.dataset.messageId) continue
    const rect = element.getBoundingClientRect()
    return rect.top < viewportBottom ? element : null
  }
  return null
}

function messageChildren(
  content: HTMLElement,
  spacer: HTMLElement | null,
): HTMLElement[] {
  const children = content.children
  const result: HTMLElement[] = []
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    if (child instanceof HTMLElement && child !== spacer) {
      result.push(child)
    }
  }
  return result
}

function findFirstScrollAnchorFrom(
  items: readonly HTMLElement[],
  startIndex: number,
): HTMLElement | null {
  for (let index = startIndex; index < items.length; index += 1) {
    const item = items[index]
    if (item?.dataset.scrollAnchor === "true") return item
  }
  return null
}

function findUnhandledScrollAnchor(
  items: readonly HTMLElement[],
  handled: WeakSet<HTMLElement>,
): HTMLElement | null {
  for (const item of items) {
    if (item.dataset.scrollAnchor === "true" && !handled.has(item)) return item
  }
  return null
}

function hasMultipleScrollAnchorsFrom(
  items: readonly HTMLElement[],
  startIndex: number,
): boolean {
  let count = 0
  for (let index = startIndex; index < items.length; index += 1) {
    if (items[index]?.dataset.scrollAnchor === "true") {
      count += 1
      if (count > 1) return true
    }
  }
  return false
}

function findLastScrollAnchor(items: readonly HTMLElement[]): HTMLElement | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.dataset.scrollAnchor === "true") return item
  }
  return null
}

function elementTopInViewport(element: HTMLElement, viewport: HTMLElement): number {
  return element.getBoundingClientRect().top - viewport.getBoundingClientRect().top
}

function elementOffsetInViewport(element: HTMLElement, viewport: HTMLElement): number {
  return elementTopInViewport(element, viewport) + viewport.scrollTop
}

function maxScrollTop(viewport: HTMLElement): number {
  return Math.max(0, viewport.scrollHeight - viewport.clientHeight)
}

function computeTargetScrollTop({
  align,
  element,
  scrollMargin,
  content,
  viewport,
}: {
  align: MessageScrollerScrollAlign
  element: HTMLElement
  scrollMargin: number
  content: HTMLElement
  viewport: HTMLElement
}): number {
  const offset = elementOffsetInViewport(element, viewport)
  const height = element.getBoundingClientRect().height
  const padding = readContentPadding(content)
  if (align === "center") {
    const available = Math.max(0, viewport.clientHeight - padding.start - padding.end)
    return offset - padding.start - (available - height) / 2 - scrollMargin
  }
  if (align === "end") {
    return offset - viewport.clientHeight + height + padding.end + scrollMargin
  }
  if (align === "nearest") {
    const bottom = offset + height
    const viewTop = viewport.scrollTop + padding.start
    const viewBottom = viewport.scrollTop + viewport.clientHeight - padding.end
    if (offset >= viewTop && bottom <= viewBottom) return viewport.scrollTop
    if (offset < viewTop) return offset - padding.start - scrollMargin
    return bottom - viewport.clientHeight + padding.end + scrollMargin
  }
  return offset - padding.start - scrollMargin
}

function computeVisibilitySnapshot({
  content,
  spacer,
  viewport,
  scrollMargin,
  scrollPreviousItemPeek,
  visibleMessageIds,
}: {
  content: HTMLElement | null
  spacer: HTMLElement | null
  viewport: HTMLElement | null
  scrollMargin: number
  scrollPreviousItemPeek: number
  visibleMessageIds: ReadonlySet<string>
}): MessageScrollerVisibilityState {
  if (!content || !viewport) return EMPTY_VISIBILITY
  const items = messageChildren(content, spacer)
  const useFallback = typeof IntersectionObserver === "undefined"
  const viewportRect = viewport.getBoundingClientRect()
  const anchorLine = viewportRect.top + scrollMargin + scrollPreviousItemPeek
  const visible: string[] = []
  let currentAnchorId: string | null = null

  if (useFallback) {
    const first = findFirstVisibleItem(items, anchorLine, viewportRect.bottom)
    const startIndex = first ? Math.max(0, items.indexOf(first)) : items.length
    for (let index = startIndex; index < items.length; index += 1) {
      const item = items[index]
      const messageId = item?.dataset.messageId
      if (!item || !messageId) continue
      const rect = item.getBoundingClientRect()
      if (rect.top >= viewportRect.bottom) break
      if (rect.bottom > anchorLine) visible.push(messageId)
      if (item.dataset.scrollAnchor === "true" && rect.top <= anchorLine + PIXEL_EPSILON) {
        currentAnchorId = messageId
      }
    }
  } else {
    for (const item of items) {
      const messageId = item.dataset.messageId
      if (!messageId) continue
      if (visibleMessageIds.has(messageId)) visible.push(messageId)
      if (item.dataset.scrollAnchor === "true") {
        const rect = item.getBoundingClientRect()
        if (rect.top <= anchorLine + PIXEL_EPSILON) currentAnchorId = messageId
      }
    }
  }
  return visible.length === 0 && currentAnchorId === null
    ? EMPTY_VISIBILITY
    : { currentAnchorId, visibleMessageIds: visible }
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T): void {
  if (typeof ref === "function") {
    ref(value)
  } else if (ref && typeof ref === "object" && "current" in ref) {
    ;(ref as React.MutableRefObject<T>).current = value
  }
}

const ScrollerContext = React.createContext<ScrollerContextValue | null>(null)
const RegisterMessageContext = React.createContext<RegisterMessageFn | null>(null)

function useScrollerContext(): ScrollerContextValue {
  const value = React.use(ScrollerContext)
  if (!value) {
    throw new Error("useMessageScroller must be used within a MessageScroller.")
  }
  return value
}

function useRegisterMessage(): RegisterMessageFn {
  const value = React.use(RegisterMessageContext)
  if (!value) {
    throw new Error("MessageScrollerItem must be used within a MessageScroller.")
  }
  return value
}

function usePendingDefaultScroll(): boolean {
  const { pendingDefaultScrollStore } = useScrollerContext()
  return React.useSyncExternalStore(
    pendingDefaultScrollStore.subscribe,
    pendingDefaultScrollStore.getSnapshot,
    pendingDefaultScrollStore.getSnapshot,
  )
}

function useMessageScroller() {
  const { scrollToEnd, scrollToMessage, scrollToStart } = useScrollerContext()
  return React.useMemo(
    () => ({ scrollToEnd, scrollToMessage, scrollToStart }),
    [scrollToEnd, scrollToMessage, scrollToStart],
  )
}

function useMessageScrollerScrollable(): MessageScrollerScrollable {
  const { stateStore } = useScrollerContext()
  return React.useSyncExternalStore(
    stateStore.subscribe,
    stateStore.getSnapshot,
    stateStore.getSnapshot,
  )
}

function useMessageScrollerVisibility(): MessageScrollerVisibilityState {
  const { observeVisibility, unobserveVisibility, visibilityStore } =
    useScrollerContext()
  const subscribe = React.useCallback(
    (listener: () => void) =>
      visibilityStore.subscribe(listener, observeVisibility, unobserveVisibility),
    [observeVisibility, unobserveVisibility, visibilityStore],
  )
  return React.useSyncExternalStore(
    subscribe,
    visibilityStore.getSnapshot,
    visibilityStore.getSnapshot,
  )
}

function MessageScrollerProvider({
  autoScroll = false,
  children,
  defaultScrollPosition = "end",
  scrollEdgeThreshold = DEFAULT_EDGE_THRESHOLD,
  scrollPreviousItemPeek = DEFAULT_PREVIOUS_ITEM_PEEK,
  scrollMargin = DEFAULT_SCROLL_MARGIN,
}: {
  children?: React.ReactNode
  autoScroll?: boolean
  defaultScrollPosition?: MessageScrollerDefaultScrollPosition
  scrollEdgeThreshold?: number
  scrollPreviousItemPeek?: number
  scrollMargin?: number
}) {
  const autoScrollRef = React.useRef(autoScroll)
  const autoscrollingRef = React.useRef(false)
  const autoscrollingTimeoutRef = React.useRef<number | null>(null)
  const contentRef = React.useRef<HTMLDivElement | null>(null)
  const defaultScrollPositionAppliedRef = React.useRef(false)
  const defaultScrollPositionRef = React.useRef(defaultScrollPosition)
  const firstItemRef = React.useRef<HTMLElement | null>(null)
  const handledScrollAnchorsRef = React.useRef(new WeakSet<HTMLElement>())
  const itemCountRef = React.useRef(0)
  const lastScrollTopRef = React.useRef(0)
  const messageElementsRef = React.useRef(new Map<string, HTMLElement>())
  const modeRef = React.useRef<ScrollMode>(
    autoScroll ? "following-bottom" : "free-scrolling",
  )
  const pendingScrollFrameRef = React.useRef<number | null>(null)
  const pendingScrollToMessageRef = React.useRef<PendingScrollToMessage | null>(null)
  const prependRestoreRef = React.useRef<PrependAnchor | null>(null)
  const preserveScrollOnPrependRef = React.useRef(true)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const scrollEdgeThresholdRef = React.useRef(scrollEdgeThreshold)
  const scrollMarginRef = React.useRef(scrollMargin)
  const scrollPreviousItemPeekRef = React.useRef(scrollPreviousItemPeek)
  const spacerGapRef = React.useRef(0)
  const spacerHeightRef = React.useRef(0)
  const spacerRef = React.useRef<HTMLDivElement | null>(null)
  const stateFrameRef = React.useRef<number | null>(null)
  const streamingTurnRef = React.useRef<HTMLElement | null>(null)
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const visibilityFrameRef = React.useRef<number | null>(null)
  const visibilityObserverRef = React.useRef<IntersectionObserver | null>(null)
  const visibleMessageIdsRef = React.useRef(new Set<string>())

  const [stores] = React.useState(() => ({
    pendingDefaultScrollStore: createStore(
      defaultScrollPosition === "end" || defaultScrollPosition === "last-anchor",
      (left, right) => left === right,
    ),
    stateStore: createStore(EMPTY_SCROLLABLE, sameScrollable),
    visibilityStore: createStore(EMPTY_VISIBILITY, sameVisibility),
  }))

  autoScrollRef.current = autoScroll
  scrollEdgeThresholdRef.current = scrollEdgeThreshold
  scrollMarginRef.current = scrollMargin
  scrollPreviousItemPeekRef.current = scrollPreviousItemPeek
  if (defaultScrollPositionRef.current !== defaultScrollPosition) {
    defaultScrollPositionRef.current = defaultScrollPosition
    defaultScrollPositionAppliedRef.current = false
  }

  const clearPendingDefaultScroll = React.useCallback(() => {
    stores.pendingDefaultScrollStore.setSnapshot(false)
  }, [stores.pendingDefaultScrollStore])

  const markDefaultScrollApplied = React.useCallback(() => {
    defaultScrollPositionAppliedRef.current = true
    clearPendingDefaultScroll()
  }, [clearPendingDefaultScroll])

  const applyHostAttributes = React.useCallback(
    (edges: MessageScrollerScrollable) => {
      const value = [edges.start && "start", edges.end && "end"]
        .filter(Boolean)
        .join(" ")
      const autoscrolling = autoscrollingRef.current
      for (const node of [rootRef.current, viewportRef.current]) {
        if (!node) continue
        if (value) node.setAttribute("data-scrollable", value)
        else node.removeAttribute("data-scrollable")
        node.toggleAttribute("data-autoscrolling", autoscrolling)
      }
    },
    [],
  )

  const updateScrollMode = React.useCallback(
    (edges: MessageScrollerScrollable) => {
      const top = viewportRef.current?.scrollTop ?? 0
      const movedUp = top < lastScrollTopRef.current - PIXEL_EPSILON
      lastScrollTopRef.current = top
      if (
        autoScrollRef.current &&
        !edges.end &&
        modeRef.current !== "settling-jump" &&
        modeRef.current !== "anchored-to-message"
      ) {
        modeRef.current = "following-bottom"
      } else if (
        modeRef.current === "following-bottom" &&
        edges.end &&
        movedUp &&
        !autoscrollingRef.current
      ) {
        modeRef.current = "free-scrolling"
      }
    },
    [],
  )

  const commitScrollState = React.useCallback(() => {
    const viewport = viewportRef.current
    const edges = viewport
      ? computeScrollableEdges({
          scrollTop: viewport.scrollTop,
          scrollHeight: viewport.scrollHeight,
          clientHeight: viewport.clientHeight,
          spacerHeight: spacerHeightRef.current,
          scrollEdgeThreshold: scrollEdgeThresholdRef.current,
        })
      : EMPTY_SCROLLABLE
    updateScrollMode(edges)
    const published =
      modeRef.current === "following-bottom" ? { ...edges, end: false } : edges
    applyHostAttributes(published)
    stores.stateStore.setSnapshot(published)
  }, [applyHostAttributes, stores.stateStore, updateScrollMode])

  const scheduleStateCommit = React.useCallback(() => {
    if (stateFrameRef.current !== null) return
    stateFrameRef.current = window.requestAnimationFrame(() => {
      stateFrameRef.current = null
      commitScrollState()
    })
  }, [commitScrollState])

  const scheduleVisibilitySync = React.useCallback(() => {
    if (!stores.visibilityStore.hasListeners() || visibilityFrameRef.current !== null) {
      return
    }
    visibilityFrameRef.current = window.requestAnimationFrame(() => {
      visibilityFrameRef.current = null
      if (!stores.visibilityStore.hasListeners()) return
      stores.visibilityStore.setSnapshot(
        computeVisibilitySnapshot({
          content: contentRef.current,
          spacer: spacerRef.current,
          viewport: viewportRef.current,
          scrollMargin: scrollMarginRef.current,
          scrollPreviousItemPeek: scrollPreviousItemPeekRef.current,
          visibleMessageIds: visibleMessageIdsRef.current,
        }),
      )
    })
  }, [stores.visibilityStore])

  const setAutoscrolling = React.useCallback(
    (active: boolean) => {
      if (autoscrollingTimeoutRef.current !== null) {
        window.clearTimeout(autoscrollingTimeoutRef.current)
        autoscrollingTimeoutRef.current = null
      }
      if (autoscrollingRef.current !== active) {
        autoscrollingRef.current = active
        commitScrollState()
      }
      if (active) {
        autoscrollingTimeoutRef.current = window.setTimeout(() => {
          autoscrollingTimeoutRef.current = null
          autoscrollingRef.current = false
          commitScrollState()
        }, AUTOSCROLL_RELEASE_MS)
      }
    },
    [commitScrollState],
  )

  const setSpacerHeight = React.useCallback((height: number) => {
    const spacer = spacerRef.current
    if (!spacer) return
    const next = Math.max(0, Math.ceil(height))
    if (spacerHeightRef.current === next) return
    spacerHeightRef.current = next
    spacer.hidden = next === 0
    spacer.style.height = `${next}px`
    spacer.style.marginTop = next > 0 ? `${-spacerGapRef.current}px` : ""
  }, [])

  const scrollViewportTo = React.useCallback(
    (
      top: number,
      {
        behavior = "auto",
        autoscrolling = false,
      }: { behavior?: ScrollBehavior; autoscrolling?: boolean } = {},
    ) => {
      const viewport = viewportRef.current
      if (!viewport) return
      const clamped = Math.max(0, top)
      if (Math.abs(viewport.scrollTop - clamped) <= PIXEL_EPSILON) {
        viewport.scrollTop = clamped
        commitScrollState()
        return
      }
      if (autoscrolling) setAutoscrolling(true)
      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ top: clamped, behavior })
      } else {
        viewport.scrollTop = clamped
      }
      scheduleStateCommit()
    },
    [commitScrollState, scheduleStateCommit, setAutoscrolling],
  )

  const scrollToStart = React.useCallback(
    ({ behavior = "auto" }: MessageScrollerScrollOptions = {}) => {
      if (!viewportRef.current) return false
      setSpacerHeight(0)
      streamingTurnRef.current = null
      modeRef.current = "free-scrolling"
      scrollViewportTo(0, { behavior })
      scheduleVisibilitySync()
      return true
    },
    [scheduleVisibilitySync, scrollViewportTo, setSpacerHeight],
  )

  const scrollToEnd = React.useCallback(
    ({ behavior = "auto" }: MessageScrollerScrollOptions = {}) => {
      const viewport = viewportRef.current
      if (!viewport) return false
      setSpacerHeight(0)
      streamingTurnRef.current = null
      modeRef.current = autoScrollRef.current ? "following-bottom" : "free-scrolling"
      scrollViewportTo(maxScrollTop(viewport), { autoscrolling: true, behavior })
      scheduleVisibilitySync()
      return true
    },
    [scheduleVisibilitySync, scrollViewportTo, setSpacerHeight],
  )

  const scrollToElement = React.useCallback(
    (
      element: HTMLElement,
      {
        align = "start",
        behavior = "auto",
        scrollMargin: margin = scrollMarginRef.current,
      }: MessageScrollerScrollOptions = {},
      { keepPreviousPeek = false }: { keepPreviousPeek?: boolean } = {},
    ) => {
      const content = contentRef.current
      const viewport = viewportRef.current
      if (!content || !viewport || !content.contains(element)) return false
      const targetTop = computeTargetScrollTop({
        align,
        element,
        scrollMargin: keepPreviousPeek
          ? margin + scrollPreviousItemPeekRef.current
          : margin,
        content,
        viewport,
      })
      const unspacedHeight = Math.max(0, viewport.scrollHeight - spacerHeightRef.current)
      const neededSpacer = targetTop + viewport.clientHeight - unspacedHeight
      setSpacerHeight(neededSpacer)
      if (preserveScrollOnPrependRef.current) {
        prependRestoreRef.current = {
          element,
          viewportTop: elementTopInViewport(element, viewport),
        }
      }
      modeRef.current = keepPreviousPeek ? "anchored-to-message" : "settling-jump"
      streamingTurnRef.current = keepPreviousPeek ? element : null
      scrollViewportTo(targetTop, { behavior })
      scheduleVisibilitySync()
      return true
    },
    [scheduleVisibilitySync, scrollViewportTo, setSpacerHeight],
  )

  const reanchorToAnchoredMessage = React.useCallback(() => {
    const anchored = streamingTurnRef.current
    if (
      !anchored ||
      !anchored.isConnected ||
      modeRef.current !== "anchored-to-message"
    ) {
      return false
    }
    return scrollToElement(anchored, { align: "start" }, { keepPreviousPeek: true })
  }, [scrollToElement])

  const scrollToMessage = React.useCallback(
    (messageId: string, options?: MessageScrollerScrollOptions) => {
      const element = messageElementsRef.current.get(messageId)
      if (element) {
        markDefaultScrollApplied()
        if (scrollToElement(element, options)) {
          pendingScrollToMessageRef.current = null
          return true
        }
        pendingScrollToMessageRef.current = { messageId, options }
        return true
      }
      if (itemCountRef.current === 0) {
        pendingScrollToMessageRef.current = { messageId, options }
        markDefaultScrollApplied()
        return true
      }
      return false
    },
    [markDefaultScrollApplied, scrollToElement],
  )

  const flushPendingScrollToMessage = React.useCallback(() => {
    const pending = pendingScrollToMessageRef.current
    if (!pending) return false
    const element = messageElementsRef.current.get(pending.messageId)
    if (!element || !scrollToElement(element, pending.options)) return false
    pendingScrollToMessageRef.current = null
    markDefaultScrollApplied()
    return true
  }, [markDefaultScrollApplied, scrollToElement])

  const capturePrependAnchor = React.useCallback(() => {
    if (!preserveScrollOnPrependRef.current) {
      prependRestoreRef.current = null
      return
    }
    const content = contentRef.current
    const viewport = viewportRef.current
    if (!content || !viewport) {
      prependRestoreRef.current = null
      return
    }
    const items = messageChildren(content, spacerRef.current)
    const viewportRect = viewport.getBoundingClientRect()
    const visible = findFirstVisibleItem(items, viewportRect.top, viewportRect.bottom)
    prependRestoreRef.current = visible
      ? { element: visible, viewportTop: elementTopInViewport(visible, viewport) }
      : null
  }, [])

  const restorePrependAnchor = React.useCallback(() => {
    const saved = prependRestoreRef.current
    const viewport = viewportRef.current
    if (!saved || !viewport || !saved.element.isConnected) return false
    const delta = elementTopInViewport(saved.element, viewport) - saved.viewportTop
    if (Math.abs(delta) <= PIXEL_EPSILON) return false
    viewport.scrollTop += delta
    saved.viewportTop = elementTopInViewport(saved.element, viewport)
    scheduleStateCommit()
    scheduleVisibilitySync()
    return true
  }, [scheduleStateCommit, scheduleVisibilitySync])

  const schedulePendingScrollFlush = React.useCallback(() => {
    if (pendingScrollFrameRef.current !== null) return
    pendingScrollFrameRef.current = window.requestAnimationFrame(() => {
      pendingScrollFrameRef.current = null
      if (flushPendingScrollToMessage()) capturePrependAnchor()
    })
  }, [capturePrependAnchor, flushPendingScrollToMessage])

  const applyDefaultScrollPosition = React.useCallback(() => {
    if (
      !defaultScrollPosition ||
      defaultScrollPositionAppliedRef.current ||
      itemCountRef.current === 0
    ) {
      return false
    }
    let applied = false
    if (defaultScrollPosition === "last-anchor") {
      const content = contentRef.current
      const viewport = viewportRef.current
      const anchor =
        content && viewport
          ? findLastScrollAnchor(messageChildren(content, spacerRef.current))
          : null
      if (!content || !viewport || !anchor) {
        applied = scrollToEnd({ behavior: "auto" })
      } else {
        const anchorOffset = elementOffsetInViewport(anchor, viewport)
        const unspacedHeight = Math.max(0, viewport.scrollHeight - spacerHeightRef.current)
        applied =
          unspacedHeight - anchorOffset <= viewport.clientHeight
            ? scrollToEnd({ behavior: "auto" })
            : scrollToElement(anchor, { align: "start" }, { keepPreviousPeek: true })
      }
    } else if (defaultScrollPosition === "end") {
      applied = scrollToEnd({ behavior: "auto" })
    } else {
      applied = scrollToStart({ behavior: "auto" })
    }
    if (!applied) return false
    markDefaultScrollApplied()
    return true
  }, [
    defaultScrollPosition,
    markDefaultScrollApplied,
    scrollToElement,
    scrollToEnd,
    scrollToStart,
  ])

  const handleContentChange = React.useCallback(() => {
    const content = contentRef.current
    if (!content) return
    const items = messageChildren(content, spacerRef.current)
    const previousCount = itemCountRef.current
    const previousFirst = firstItemRef.current
    itemCountRef.current = items.length
    firstItemRef.current = items[0] ?? null

    if (!flushPendingScrollToMessage()) {
      if (previousCount === 0) {
        if (
          !applyDefaultScrollPosition() &&
          !(items.length > 0 && autoScrollRef.current && scrollToEnd({ behavior: "auto" }))
        ) {
          commitScrollState()
          scheduleVisibilitySync()
        }
      } else {
        const previousFirstIndex = previousFirst ? items.indexOf(previousFirst) : -1
        if (preserveScrollOnPrependRef.current && previousFirstIndex > 0) {
          restorePrependAnchor()
        } else if (items.length > previousCount) {
          const anchor = findFirstScrollAnchorFrom(items, previousCount)
          if (anchor) {
            if (
              autoScrollRef.current &&
              modeRef.current === "following-bottom" &&
              hasMultipleScrollAnchorsFrom(items, previousCount)
            ) {
              scrollToEnd({ behavior: "auto" })
            } else {
              scrollToElement(anchor, { align: "start" }, { keepPreviousPeek: true })
              handledScrollAnchorsRef.current.add(anchor)
            }
          } else if (modeRef.current === "following-bottom" && autoScrollRef.current) {
            scrollToEnd({ behavior: "auto" })
          } else {
            commitScrollState()
            scheduleVisibilitySync()
          }
        } else if (items.length === previousCount) {
          const unhandledAnchor = findUnhandledScrollAnchor(
            items,
            handledScrollAnchorsRef.current,
          )
          if (unhandledAnchor) {
            scrollToElement(
              unhandledAnchor,
              { align: "start" },
              { keepPreviousPeek: true },
            )
            handledScrollAnchorsRef.current.add(unhandledAnchor)
          } else if (modeRef.current === "following-bottom" && autoScrollRef.current) {
            scrollToEnd({ behavior: "auto" })
          } else {
            commitScrollState()
            scheduleVisibilitySync()
          }
        } else if (modeRef.current === "following-bottom" && autoScrollRef.current) {
          scrollToEnd({ behavior: "auto" })
        } else {
          commitScrollState()
          scheduleVisibilitySync()
        }
      }
    }

    if (preserveScrollOnPrependRef.current) {
      capturePrependAnchor()
    }
  }, [
    applyDefaultScrollPosition,
    capturePrependAnchor,
    commitScrollState,
    flushPendingScrollToMessage,
    restorePrependAnchor,
    scheduleVisibilitySync,
    scrollToElement,
    scrollToEnd,
  ])

  const handleResize = React.useCallback(() => {
    if (modeRef.current === "following-bottom" && autoScrollRef.current) {
      scrollToEnd({ behavior: "auto" })
      return
    }
    const previousSpacer = spacerHeightRef.current
    if (reanchorToAnchoredMessage()) {
      if (autoScrollRef.current && previousSpacer > 0 && spacerHeightRef.current === 0) {
        scrollToEnd({ behavior: "auto" })
      }
      return
    }
    scheduleStateCommit()
    scheduleVisibilitySync()
  }, [
    reanchorToAnchoredMessage,
    scheduleStateCommit,
    scheduleVisibilitySync,
    scrollToEnd,
  ])

  const observeVisibility = React.useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport || !stores.visibilityStore.hasListeners()) return
    if (typeof IntersectionObserver === "undefined") {
      scheduleVisibilitySync()
      return
    }
    if (!visibilityObserverRef.current) {
      visibilityObserverRef.current = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const target = entry.target
            if (!(target instanceof HTMLElement)) continue
            const messageId = target.dataset.messageId
            if (!messageId) continue
            if (entry.isIntersecting) visibleMessageIdsRef.current.add(messageId)
            else visibleMessageIdsRef.current.delete(messageId)
          }
          scheduleVisibilitySync()
        },
        {
          root: viewport,
          rootMargin: `${-(scrollMarginRef.current + scrollPreviousItemPeekRef.current)}px 0px 0px 0px`,
          threshold: [0, 0.01, 0.5, 1],
        },
      )
    }
    messageElementsRef.current.forEach((element) => {
      visibilityObserverRef.current?.observe(element)
    })
    scheduleVisibilitySync()
  }, [scheduleVisibilitySync, stores.visibilityStore])

  const unobserveVisibility = React.useCallback(() => {
    if (visibilityFrameRef.current !== null) {
      window.cancelAnimationFrame(visibilityFrameRef.current)
      visibilityFrameRef.current = null
    }
    visibilityObserverRef.current?.disconnect()
    visibilityObserverRef.current = null
    visibleMessageIdsRef.current.clear()
    stores.visibilityStore.setSnapshot(EMPTY_VISIBILITY)
  }, [stores.visibilityStore])

  const registerMessage = React.useCallback<RegisterMessageFn>(
    (messageId, element, previous) => {
      if (element) {
        messageElementsRef.current.set(messageId, element)
        visibilityObserverRef.current?.observe(element)
        scheduleVisibilitySync()
        if (pendingScrollToMessageRef.current?.messageId === messageId) {
          schedulePendingScrollFlush()
        }
        return
      }
      if (previous && messageElementsRef.current.get(messageId) === previous) {
        messageElementsRef.current.delete(messageId)
        visibleMessageIdsRef.current.delete(messageId)
        visibilityObserverRef.current?.unobserve(previous)
        scheduleVisibilitySync()
      }
    },
    [schedulePendingScrollFlush, scheduleVisibilitySync],
  )

  const userScrollIntent = React.useCallback(() => {
    if (
      modeRef.current === "following-bottom" ||
      modeRef.current === "anchored-to-message" ||
      modeRef.current === "settling-jump"
    ) {
      streamingTurnRef.current = null
      modeRef.current = "free-scrolling"
    }
  }, [])

  const syncHostAttributes = React.useCallback(() => {
    applyHostAttributes(stores.stateStore.getSnapshot())
  }, [applyHostAttributes, stores.stateStore])

  const setRootElement = React.useCallback(
    (element: HTMLDivElement | null) => {
      rootRef.current = element
      if (element) syncHostAttributes()
    },
    [syncHostAttributes],
  )

  const setViewportElement = React.useCallback(
    (element: HTMLDivElement | null) => {
      viewportRef.current = element
      if (element) syncHostAttributes()
    },
    [syncHostAttributes],
  )

  const setContentElement = React.useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element
  }, [])

  const setSpacerElement = React.useCallback((element: HTMLDivElement | null) => {
    spacerRef.current = element
    spacerGapRef.current = readContentGap(element?.parentElement ?? null)
  }, [])

  const syncAfterScroll = React.useCallback(() => {
    commitScrollState()
    scheduleVisibilitySync()
    if (preserveScrollOnPrependRef.current) {
      capturePrependAnchor()
    }
  }, [capturePrependAnchor, commitScrollState, scheduleVisibilitySync])

  React.useLayoutEffect(() => {
    if (!applyDefaultScrollPosition() && itemCountRef.current === 0) {
      clearPendingDefaultScroll()
    }
  }, [applyDefaultScrollPosition, clearPendingDefaultScroll])

  React.useEffect(
    () => () => {
      if (stateFrameRef.current !== null) {
        window.cancelAnimationFrame(stateFrameRef.current)
        stateFrameRef.current = null
      }
      if (visibilityFrameRef.current !== null) {
        window.cancelAnimationFrame(visibilityFrameRef.current)
        visibilityFrameRef.current = null
      }
      if (autoscrollingTimeoutRef.current !== null) {
        window.clearTimeout(autoscrollingTimeoutRef.current)
        autoscrollingTimeoutRef.current = null
      }
      if (pendingScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(pendingScrollFrameRef.current)
        pendingScrollFrameRef.current = null
      }
      visibilityObserverRef.current?.disconnect()
      visibilityObserverRef.current = null
    },
    [],
  )

  React.useLayoutEffect(() => {
    if (autoScroll && modeRef.current === "following-bottom" && itemCountRef.current > 0) {
      scrollToEnd({ behavior: "auto" })
      return
    }
    commitScrollState()
  }, [autoScroll, commitScrollState, scrollToEnd])

  const contextValue = React.useMemo<ScrollerContextValue>(
    () => ({
      handleContentChange,
      handleResize,
      observeVisibility,
      pendingDefaultScrollStore: stores.pendingDefaultScrollStore,
      preserveScrollOnPrependRef,
      scrollToEnd,
      scrollToMessage,
      scrollToStart,
      setContentElement,
      setRootElement,
      setSpacerElement,
      setViewportElement,
      stateStore: stores.stateStore,
      syncAfterScroll,
      unobserveVisibility,
      userScrollIntent,
      viewportRef,
      visibilityStore: stores.visibilityStore,
    }),
    [
      handleContentChange,
      handleResize,
      observeVisibility,
      scrollToEnd,
      scrollToMessage,
      scrollToStart,
      setContentElement,
      setRootElement,
      setSpacerElement,
      setViewportElement,
      stores.pendingDefaultScrollStore,
      stores.stateStore,
      stores.visibilityStore,
      syncAfterScroll,
      unobserveVisibility,
      userScrollIntent,
    ],
  )

  return (
    <ScrollerContext value={contextValue}>
      <RegisterMessageContext value={registerMessage}>
        {children}
      </RegisterMessageContext>
    </ScrollerContext>
  )
}

function MessageScroller({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  const { setRootElement } = useScrollerContext()
  const pendingDefaultScroll = usePendingDefaultScroll()
  return (
    <div
      ref={setRootElement}
      data-slot="message-scroller"
      className={cn(
        "group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden",
        className,
      )}
      {...(pendingDefaultScroll ? { "data-pending-scroll": "" } : undefined)}
      {...props}
    >
      {children}
    </div>
  )
}

function MessageScrollerViewport({
  "aria-label": ariaLabel,
  className,
  children,
  onKeyDown,
  onScroll,
  onTouchMove,
  onWheel,
  preserveScrollOnPrepend = true,
  ref,
  role,
  tabIndex,
  ...props
}: React.ComponentProps<"div"> & {
  preserveScrollOnPrepend?: boolean
}) {
  const {
    handleResize,
    preserveScrollOnPrependRef,
    setViewportElement,
    syncAfterScroll,
    userScrollIntent,
    viewportRef,
  } = useScrollerContext()
  const pendingDefaultScroll = usePendingDefaultScroll()
  React.useLayoutEffect(() => {
    preserveScrollOnPrependRef.current = preserveScrollOnPrepend
  }, [preserveScrollOnPrepend, preserveScrollOnPrependRef])

  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      setViewportElement(node)
      assignRef(ref, node)
    },
    [ref, setViewportElement],
  )

  React.useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || typeof ResizeObserver === "undefined") return
    let frame = 0
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(handleResize)
    })
    observer.observe(viewport)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [handleResize, viewportRef])

  return (
    <div
      ref={setRef}
      role={role ?? "region"}
      aria-label={ariaLabel ?? "Messages"}
      tabIndex={tabIndex ?? 0}
      data-slot="message-scroller-viewport"
      className={cn(
        "size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content data-autoscrolling:scrollbar-thumb-transparent data-autoscrolling:scrollbar-track-transparent",
        className,
      )}
      onKeyDown={(event) => {
        if (USER_SCROLL_KEYS.has(event.key)) userScrollIntent()
        onKeyDown?.(event)
      }}
      onScroll={(event) => {
        syncAfterScroll()
        onScroll?.(event)
      }}
      onTouchMove={(event) => {
        userScrollIntent()
        onTouchMove?.(event)
      }}
      onWheel={(event) => {
        userScrollIntent()
        onWheel?.(event)
      }}
      {...(pendingDefaultScroll ? { "data-pending-scroll": "" } : undefined)}
      {...props}
    >
      {children}
    </div>
  )
}

function MessageScrollerContent({
  "aria-relevant": ariaRelevant,
  className,
  children,
  ref,
  role,
  spacerClassName,
  ...props
}: React.ComponentProps<"div"> & {
  spacerClassName?: string
}) {
  const {
    handleContentChange,
    handleResize,
    setContentElement,
    setSpacerElement,
  } = useScrollerContext()
  const contentNodeRef = React.useRef<HTMLDivElement | null>(null)

  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentNodeRef.current = node
      setContentElement(node)
      assignRef(ref, node)
    },
    [ref, setContentElement],
  )

  React.useLayoutEffect(() => {
    const content = contentNodeRef.current
    if (!content) return
    handleContentChange()
    if (typeof MutationObserver === "undefined") return
    const observer = new MutationObserver(() => {
      handleContentChange()
    })
    observer.observe(content, { childList: true })
    return () => observer.disconnect()
  }, [handleContentChange])

  React.useEffect(() => {
    const content = contentNodeRef.current
    if (!content || typeof ResizeObserver === "undefined") return
    let frame = 0
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(handleResize)
    })
    observer.observe(content)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [handleResize])

  return (
    <div
      ref={setRef}
      role={role ?? "log"}
      aria-relevant={ariaRelevant ?? "additions"}
      data-slot="message-scroller-content"
      className={cn("flex h-max min-h-full flex-col gap-6", className)}
      {...props}
    >
      {children}
      <div
        ref={setSpacerElement}
        aria-hidden="true"
        data-message-scroller-spacer=""
        hidden
        className={spacerClassName}
      />
    </div>
  )
}

function MessageScrollerItem({
  className,
  messageId,
  ref,
  scrollAnchor = false,
  ...props
}: React.ComponentProps<"div"> & {
  messageId?: string
  scrollAnchor?: boolean
}) {
  const registerMessage = useRegisterMessage()
  const previousRef = React.useRef<HTMLDivElement | null>(null)
  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      const previous = previousRef.current
      previousRef.current = node
      if (messageId) registerMessage(messageId, node, previous)
      assignRef(ref, node)
    },
    [messageId, ref, registerMessage],
  )

  return (
    <div
      ref={setRef}
      data-slot="message-scroller-item"
      data-message-id={messageId}
      data-scroll-anchor={scrollAnchor ? "true" : "false"}
      className={cn(
        "min-w-0 shrink-0 [contain-intrinsic-size:auto_10rem] [content-visibility:auto]",
        className,
      )}
      {...props}
    />
  )
}

function MessageScrollerButton({
  behavior = "smooth",
  direction = "end",
  className,
  children,
  onClick,
  render,
  tabIndex,
  type = "button",
  variant = "secondary",
  size = "icon-sm",
  ...props
}: Omit<React.ComponentProps<typeof Button>, "children" | "onClick"> & {
  behavior?: ScrollBehavior
  direction?: MessageScrollerButtonDirection
  children?: React.ReactNode
  onClick?: React.MouseEventHandler<HTMLButtonElement>
}) {
  const { scrollToEnd, scrollToStart, stateStore } = useScrollerContext()
  const active = React.useSyncExternalStore(
    stateStore.subscribe,
    () => {
      const snapshot = stateStore.getSnapshot()
      return direction === "start" ? snapshot.start : snapshot.end
    },
    () => {
      const snapshot = stateStore.getSnapshot()
      return direction === "start" ? snapshot.start : snapshot.end
    },
  )

  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      render={render}
      inert={!active}
      tabIndex={active ? tabIndex : -1}
      data-slot="message-scroller-button"
      data-direction={direction}
      data-variant={variant}
      data-size={size}
      data-active={active ? "true" : "false"}
      className={cn(
        "absolute inset-s-1/2 -translate-x-1/2 border-border bg-background text-foreground transition-[translate,scale,opacity] duration-200 hover:bg-muted hover:text-foreground data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:duration-400 data-[active=false]:ease-[cubic-bezier(0.7,0,0.84,0)] data-[active=true]:translate-y-0 data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[active=true]:ease-[cubic-bezier(0.23,1,0.32,1)] data-[direction=end]:bottom-4 data-[direction=end]:data-[active=false]:translate-y-full data-[direction=start]:top-4 data-[direction=start]:data-[active=false]:-translate-y-full rtl:translate-x-1/2 data-[direction=start]:[&_svg]:rotate-180",
        className,
      )}
      onClick={(event) => {
        if (!active) return
        onClick?.(event)
        if (event.defaultPrevented) return
        event.currentTarget.blur()
        if (direction === "start") scrollToStart({ behavior })
        else scrollToEnd({ behavior })
      }}
      {...props}
    >
      {children ?? (
        <>
          <ArrowDownIcon />
          <span className="sr-only">
            {direction === "end" ? "Scroll to end" : "Scroll to start"}
          </span>
        </>
      )}
    </Button>
  )
}

export {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
}
