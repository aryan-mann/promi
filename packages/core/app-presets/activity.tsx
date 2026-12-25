import { useTool } from "@promi/runtime";
import { Stack, Button, Text } from "@promi/ui";

export default function Activity() {
  const thread = useTool("this_thread");
  return <Stack>
    <Text>{thread.data ? `${thread.data.messageCount} messages · ${thread.data.unreadCount} unread` : "Read this chat’s message counts with your approval."}</Text>
    <Button disabled={thread.pending} onClick={() => thread.call({ operation: "read" })}>
      {thread.pending ? "Waiting…" : thread.data ? "Refresh" : "Show counts"}
    </Button>
    {thread.error && <Text muted>{thread.error}</Text>}
  </Stack>;
}
