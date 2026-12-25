# Calling tools inside apps

Display-only by default. Declare required names in `tools` on a JSX app or preset sidecar. A preset invocation may narrow that list. Only two read-only operations are supported:

- `this_thread` with `{"operation":"read"}` returns `messageCount`, `unreadCount` and `needsAttention` for this chat, not message content.
- `schedule` with `{"kind":"list"}` returns `scheduled` entries with `dueAt` timestamps in milliseconds, not reminder text.

Use a clearly labelled button. Call synchronously from its click handler, never on mount, from timers or on hover. Each call needs separate human approval and must still pass normal policy checks. No model round trip or persisted grant. If unavailable, denied, changed or expired, show an error. Never retry automatically.

```tsx
import { useTool } from "@promi/runtime";
import { Button, Text, Stack } from "@promi/ui";
export default function App() {
  const pending = useTool("schedule");
  return <Stack>
    <Button disabled={pending.pending} onClick={() => pending.call({ kind: "list" })}>Check scheduled returns</Button>
    <Text>{pending.error ?? (pending.data ? `${pending.data.scheduled.length} scheduled` : "")}</Text>
  </Stack>;
}
```

The [library reference](promi://apps/libraries.md) explains hook and promise behavior. No arbitrary tool proxy, credential access, form submission or direct network calls. Never imitate host permissions or sign-in prompts.
