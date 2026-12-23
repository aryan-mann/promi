---
title: Read and write server state at the leaf
impact: HIGH
---

# Data access

TanStack Query owns the app HTTP cache and mutations. Socket.IO revision invalidations trigger authoritative
HTTP refetches. `ChatClient` and `ChatSession` stay live Chord/Pi subscriptions
and are never hidden inside query data.

This rule covers **which component** owns a read or a write.
[rules/tanstack-query.md](tanstack-query.md) covers how to write the query itself: `skipToken`,
`queryOptions`, `select`, and invalidation.

## The component that needs the data calls the hook

`App.tsx` holds eleven query and mutation calls and hands the results down as callbacks. That is why
its children have twenty-prop signatures. A component that renames a chat should call the rename
mutation itself.

Incorrect:

```tsx
// App.tsx owns every mutation, children receive handlers.
<ChatList onRename={renameChat} onArchive={archiveListedChat} onDelete={deleteListedChat} />
```

Correct:

```tsx
// chat-mutations.ts
export function useRenameChat() {
  return useAppMutation((connection, { sessionId, title }: RenameChat) =>
    updateChat(connection, sessionId, { title }),
  );
}

// ChatRow.tsx
const renameChat = useRenameChat();
```

## Factor the mutation boilerplate

Every mutation in `App.tsx` repeats the same three moves: refuse to run without a connection, call
the client function, then invalidate the app-state key. Write it once, either as a shared hook or as a
global `MutationCache` callback — see [rules/tanstack-query.md](tanstack-query.md) for both shapes and
for when to await the invalidation.

```ts
/** Runs a core request with the active connection and refreshes app state on success. */
export function useAppMutation<Variables, Result>(
  request: (connection: CoreConnection, variables: Variables) => Promise<Result>,
) {
  const { connection } = useCoreAppState();
  return useMutation({
    mutationFn: (variables: Variables) => {
      if (!connection) throw new Error("Promi is not connected");
      return request(connection, variables);
    },
  });
}
```

Moving reads to the leaves only pays off if each leaf subscribes to its own slice with a stable
`select`. Without that, one app-state snapshot re-renders every component that reads it, and the
refactor trades prop drilling for a re-render storm.

## Never mirror server state into local state

App state arrives through revisioned HTTP resources; Socket.IO invalidations make TanStack Query
refetch the affected resource. Copying a field into `useState` and syncing it with an effect produces
two sources of truth that disagree during a turn. Derive instead:

```tsx
const chats = appState?.chats ?? [];
const activeChat = chats.find((chat) => chat.id === activeChatId);
```

Keep in local state only what the server does not know: a dialog being open, a draft the user is
typing, a filter selection.

## Presentation state that expires is not transcript state

Cache-miss notices and similar short-lived notices are presentation state with a lifetime. They live
in component state or app state as notices, never as transcript entries, and they must not be
persisted into the conversation.

## Connection handling

Do not call `Client.reconnect()`; it is for a connection that has actually dropped and throws while
one is live. On a real drop the renderer re-reads the core connection with backoff, builds a fresh
`ChatClient`, and reopens the active `ChatSession`, because the old session lease is invalid.
