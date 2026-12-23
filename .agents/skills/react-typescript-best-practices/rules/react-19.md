---
title: React 19 APIs, effects, and memoization
impact: MEDIUM
---

# React 19

The renderer is on stable `react@19.3.1`, which exports `use`, `useEffectEvent`, `Activity`,
`cacheSignal`, and `ViewTransition`. Keep the stable release channel; do not adopt canary APIs for
animation alone. Native `document.startViewTransition` is available under Electron 45 and typed by
TypeScript 7.0; browser usage still needs feature detection.

## Refs are props

Function components take `ref` directly. Do not add `forwardRef`.

```tsx
function Field({ ref, ...props }: React.ComponentProps<"input">) {
  return <input ref={ref} {...props} />;
}
```

## Read context with `use()`

```tsx
const { state, actions } = use(ChatContext);
```

`use()` may be called conditionally, which `useContext` could not. Existing `useContext` in
`components/ui/` is copied registry code; leave it unless you are already editing that component.

## Effects are for synchronising with something outside React

Legitimate uses in this codebase: subscribing to Socket.IO invalidations and unsubscribing on
teardown (`app-state-query.ts`), applying the theme to `document.documentElement`, and the boot fade
timer.

Do not use an effect to compute a value from props or state. If a value can be derived during render,
derive it. If it is expensive, `useMemo`. An effect that sets state from other state causes a second
render and a visible flash.

Incorrect:

```tsx
const [visibleChats, setVisibleChats] = useState<ChatMetadata[]>([]);
useEffect(() => {
  setVisibleChats(chatsForTag(chats, selectedTag));
}, [chats, selectedTag]);
```

Correct:

```tsx
const visibleChats = chatsForTag(chats, selectedTag);
```

To reset state when an identity changes, change the `key` rather than clearing state in an effect.

Every subscription effect returns its cleanup, and every effect lists its real dependencies. When a
handler needs the latest props without re-subscribing, prefer `useEffectEvent` over a ref holding a
callback.

## Memoize on the streaming path, not everywhere

During a turn, Chord applies operation batches to its immutable replica, so the
transcript re-renders continuously. That is why `Transcript`, `TranscriptGroup`, `Message`,
`AssistantText`, and `Reasoning` are wrapped in `memo` — they are on the hot path and their props are
stable between deltas.

`memo` on a component whose parent re-renders rarely, or whose props are freshly built objects each
render, costs a comparison and buys nothing. Wrap a component in `memo` when it renders during
streaming or in a long list; otherwise leave it plain.

Use `startTransition` for updates that can yield, such as switching the active chat, so typing stays
responsive.

## Do not invent a second streaming protocol

Update the core projection and let Chord replicate its changes. `ChatSession` validates changed
items while retaining Chord's unchanged object identities. Do not add a client transcript reducer.
