import { Stack, Text, Badge } from "@promi/ui";

export default function Timeline({ args: { events } }) {
  return <Stack gap={16}>{events.map(({ when, title, detail }, index) =>
    <div key={index} style={{ display: "grid", gridTemplateColumns: "minmax(4em, 25%) 1fr", gap: 12, alignItems: "start" }}>
      <div><Badge tone="accent">{when}</Badge></div>
      {detail ? <details><summary style={{ cursor: "pointer" }}>{title}</summary><Text muted>{detail}</Text></details> : <Text>{title}</Text>}
    </div>)}
  </Stack>;
}
