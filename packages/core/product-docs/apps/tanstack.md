# TanStack inside an app

Prefer [DataTable](promi://apps/data.md) for ordinary tables. Use `@tanstack/react-table` for custom columns and sorting. For thousands of rows, `@tanstack/react-virtual` provides `useVirtualizer`: connect `getScrollElement` to a scrollable container, give it a fixed height, and render only the visible items inside a spacer of `getTotalSize()` pixels.

`@tanstack/react-query` is a **temporary cache for this app**. Promi supplies the `QueryClientProvider` when imported. It is independent of every other app and of Promi’s own queries. It adds no network, filesystem, sign-in or chat permissions. Automatic retries and refetch on window focus or reconnect are off by default.

For an approved interactive read, use a direct click handler, not an automatic query. Invoke the tool directly from the trusted click, before any await. Store the returned data with `setQueryData` if multiple panels need it. Do not put a tool request inside a query function, effect, timer or deferred mutation callback.

```tsx
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTool } from "@promi/runtime";
import { Button, Text, Stack } from "@promi/ui";

// Declare tools: ["this_thread"] in the app request.
export default function App() {
  const client = useQueryClient();
  const thread = useTool("this_thread");
  const { data } = useQuery({ queryKey: ["counts"], enabled: false, queryFn: () => null });
  return <Stack>
    <Button disabled={thread.pending} onClick={async () => {
      const counts = await thread.call({ operation: "read" });
      if (counts) client.setQueryData(["counts"], counts);
    }}>Read activity</Button>
    <Text>{thread.error ?? (data ? `${data.messageCount} messages` : "No counts yet")}</Text>
  </Stack>;
}
```

For a single button, [useTool](promi://apps/tools.md) alone is usually enough. For purely local synchronous calculations, prefer `useMemo`.
