---
title: TanStack Query in a push-based renderer
impact: HIGH
---

# TanStack Query

The renderer is on `@tanstack/react-query` 5.101. Authoritative server state arrives as revisioned
HTTP resources. WebSocket-only Socket.IO sends small, volatile section invalidations that tell Query
what to refetch, plus periodic current revision maps that recover a dropped notice. Both facts shape
every rule below.

## The client is deliberately configured for push

`main.tsx` sets `staleTime: Number.POSITIVE_INFINITY` and `refetchOnWindowFocus: false`. Those
defaults work because Socket.IO invalidations explicitly refetch changed resources. Do not lower
`staleTime` to "fix" staleness; if a value looks stale, the resource revision or invalidation is
wrong, not the cache policy.

Do not write Socket.IO payloads into resource queries: notifications carry only section and revision.
HTTP responses are authoritative and replace one complete section envelope at a time.

## Disable a query with `skipToken`, never a cast

A query whose dependency is not ready must not fabricate a placeholder key or cast the dependency.

Incorrect:

```ts
const stateQuery = useQuery({
  queryKey: connection ? coreStateKey(connection, "settings") : ["core", "pending", "state"],
  queryFn: () => fetchCoreStateSection(connection as CoreConnection, "settings"),
  enabled: Boolean(connection),
});
```

Correct:

```ts
const stateQuery = useQuery({
  queryKey: connection
    ? coreStateKey(connection, "settings")
    : ["core", "pending", "state", "settings"],
  queryFn: connection ? () => fetchCoreStateSection(connection, "settings") : skipToken,
});
```

`skipToken` behaves like `enabled: false` and additionally narrows the type, so `data` is
`T | undefined` without a cast. The one limitation: `refetch()` on a `skipToken` query throws
`Missing queryFn`. If a call site needs imperative `refetch`, use `enabled: false` and narrow inside
the query function instead.

## Define queries with `queryOptions`, not bare key helpers

`queryOptions` and `infiniteQueryOptions` colocate the key, the function, and the types, so callers
can add `select` at the usage site with inference intact and `invalidateQueries` stays type-safe.

```ts
export function settingsStateOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection
      ? coreStateKey(connection, "settings")
      : ["core", "pending", "state", "settings"] as const,
    queryFn: connection ? () => fetchCoreStateSection(connection, "settings") : skipToken,
  });
}
```

Never pass explicit generics to `useQuery`; it defeats the inference these factories exist to give.

## `select` is what makes leaf-owned reads affordable

App state is split into bootstrap, chats, settings, models, and activity resources. A component
should subscribe only to its owning resource, then use `select` for a smaller leaf. Query applies
structural sharing to the selected result, so picking several fields into a fresh object is still
referentially stable.

```ts
// Module scope: a stable identity, so Query can skip re-running it on unrelated renders.
const selectTrustedDirectories = (
  envelope: Extract<CoreStateEnvelope, { section: "settings" }>,
) => envelope.state.filesystem.trustedDirectories;

const { data: trustedDirectories } = useQuery({
  ...settingsStateOptions(connection),
  select: selectTrustedDirectories,
});
```

Query re-runs `select` when `data` changes **or** when the function identity changes. An inline arrow
is a new function every render, so it runs every render. Define selectors at module scope, or wrap
them in `useCallback` when they must close over a prop. `select` result caching is per observer, so a
genuinely expensive transformation rendered in several places needs memoization outside Query.

## Mutations

Two acceptable shapes. Pick one per codebase, not per call site.

1. **Global invalidation.** Create the `MutationCache` explicitly and invalidate there, so no mutation
   repeats the boilerplate:

   ```ts
   const queryClient = new QueryClient({
     mutationCache: new MutationCache({
       onSuccess: () => {
         queryClient.invalidateQueries();
       },
     }),
   });
   ```

   Scope it with `mutationKey`, or tag mutations with `meta: { invalidates: [["chats"]] }` and match
   them in a `predicate` using `matchQuery`.

2. **A shared hook** that supplies the connection and the invalidation once, when per-mutation control
   matters more than brevity.

Invalidation refetches matching *active* queries and marks the rest stale, so invalidating broadly is
cheaper than it looks.

Do not `await` the invalidation unless the UI must stay disabled until the refetch lands. Awaiting
keeps the mutation `pending`, which is what makes a rename feel slow and what feeds fused `busy`
flags. Mutations should invalidate only their owning resource; the corresponding Socket.IO notice is
a cross-client safety net rather than a replacement for the mutation's local ordering.

## Infinite queries

`useSessionHistory` pages compacted-away turns. Flatten and reverse pages with a stable `select` on
the infinite query rather than a `useMemo` over `query.data.pages`, and consider `maxPages` if
retained history ever grows enough to matter.

## What must not go through Query

The transcript is a live Pi protocol subscription owned by `RemoteSession`, not a query.
`experimental_streamedQuery` exists in this version and is still the wrong tool: routing transcript
deltas through the cache would be a second streaming protocol. Pending interactions and operation
state arrive through the activity resource; they are not transcript queries.

## Sources

- [Using WebSockets with React Query](https://tkdodo.eu/blog/using-web-sockets-with-react-query)
- [Automatic Query Invalidation after Mutations](https://tkdodo.eu/blog/automatic-query-invalidation-after-mutations)
- [React Query Selectors, Supercharged](https://tkdodo.eu/blog/react-query-selectors-supercharged)
- [Disabling/Pausing Queries](https://tanstack.com/query/latest/docs/framework/react/guides/disabling-queries)
