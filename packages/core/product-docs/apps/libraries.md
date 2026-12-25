# JSX library for Promi apps

Provide JSX or TSX with one default React component. Promi passes the app’s JSON arguments as a single `args` prop, including for presets. JSX needs no React import. Use local React state for interaction; reopening the app can reset it. This is a sandbox, not a form submission or a way to send chat messages.

```tsx
import { useState } from "react";
import { Card, Stack, Row, Heading, Badge, Slider, Progress } from "@promi/ui";
import { Timer } from "lucide-react";

export default function App({ args }) {
  const [minutes, setMinutes] = useState(args.minutes ?? 25);
  return <Card>
    <Stack>
      <Row className="justify-between">
        <Heading>Focus time</Heading>
        <Badge tone="accent"><Timer size={14} />{minutes} min</Badge>
      </Row>
      <Slider aria-label="Minutes" min={5} max={60} step={5}
        value={minutes} onValueChange={setMinutes} />
      <Progress aria-label="Share of one hour" value={minutes} max={60} />
    </Stack>
  </Card>;
}
```

## Imports

Use static ES imports. Import the names you need: a named import from `@promi/ui` pulls in only the matching features. A namespace import includes every UI feature. The browser can reuse matching build assets; state and data are separate for every app.

Available modules:

- `react` (React 19, including hooks) and `react/jsx-runtime` (automatic JSX).
- `react-dom` for APIs such as `createPortal` within your own document, and `clsx` for conditional classes.
- `@promi/ui` and `@promi/runtime` (named exports below). The optional components `Markdown`, `WorldMap`, `DataTable`, and `SortableList` are also named exports from `@promi/ui`.
- [Markdown and math](promi://apps/markdown.md) via `@promi/ui/markdown`.
- [Tables and sortable lists](promi://apps/data.md) via `@promi/ui/table` and `@promi/ui/sortable`. For custom interactions import `@dnd-kit/core`, `@dnd-kit/sortable` and `@dnd-kit/utilities`.
- [Offline maps](promi://apps/maps.md) via `@promi/ui/maps`, plus `d3-geo` and `topojson-client` for custom SVG projections. No remote tiles or geolocation.
- [TanStack](promi://apps/tanstack.md): `@tanstack/react-table`, `@tanstack/react-query`, `@tanstack/react-virtual`.
- `lucide-react` for icons such as `Search`, `ChevronRight`, `Check`.
- `motion/react` for `motion`, `AnimatePresence`, `useReducedMotion`. The app defaults to respecting the user’s motion preference.
- `recharts` for `ResponsiveContainer`, `LineChart`, `BarChart`, `XAxis`, `Tooltip` and other chart exports. Give a responsive chart a parent with a definite height. Set tooltip colors for both themes.
- `date-fns` for helpers such as `format`, `parseISO`, `addDays`; `zod` for `z` and validation.
- `@promi/components/Name` for a reusable local component’s own exports. Use one component name without a directory or extension.

No relative paths, arbitrary packages, other subpaths, CSS imports, dynamic imports, remote scripts or network requests. Use the root exports above. The app has no host filesystem API or persistent store.

## `@promi/ui`

Use `className` or `style` on components. Label controls with visible labels or `aria-label`; include meaningful `alt` text for images.

| Export | Usage |
| --- | --- |
| `Card` | Padded surface. Nest a `Stack` to space its contents. |
| `Stack`, `Row`, `Grid` | Vertical, wrapping horizontal, or auto-fitting layout. `gap={12}` means pixels; CSS lengths also work. `Grid columns={2}` fixes the track count. |
| `Heading`, `Text` | Heading `level={1}` through `6` (default `2`); `Text` is a span with optional `muted`. |
| `Badge` | `tone` is `neutral` (default), `accent`, `success` or `danger`. |
| `Button` | Native button, `type="button"` by default. `variant` is `primary` (default), `secondary` or `ghost`. |
| `Input`, `Select`, `Slider` | Native input, select with `<option>` children, and range input. Use native `onChange(event)` or `onValueChange(value)` (string for input/select, number for slider). |
| `Switch` | `checked` or `defaultChecked` with `onCheckedChange(boolean)`. |
| `Tabs` | `items={[{ value: "day", label: "Day", content: <p>Today</p> }]}`. Unique string values, optional `disabled` per item, `value` or `defaultValue`, `onValueChange`. |
| `Table` | Scrollable native table; supply `<thead>`, `<tbody>`, rows and cells. |
| `Progress` | Native progress, `value` out of `max` (default 100). Omit `value` for indeterminate progress. |
| `Image` | `<Image path={args.photo} alt="Trail map" />`. Use the exact absolute path declared in `images` or resolved by a preset image argument. Unavailable paths show fallback text, never a file or URL fetch. |

## Theme and Tailwind

The frame follows the selected light/dark theme. Use `var(--text)`, `var(--text-dim)`, `var(--bg)`, `var(--bg-raised)`, `var(--border)` and `var(--accent)` in inline styles or chart props.

Tailwind is **precompiled**, not a runtime compiler. Common utilities include `flex`, `items-center`, `justify-between`, `grid-cols-1` through `grid-cols-6`, `sm:grid-cols-2`, `md:flex-row`, spacing and gaps at whole steps 0–8, `w-full`, `min-w-0`, `text-xs` through `text-4xl`, `font-medium`, `tabular-nums`, `rounded-lg`, `border`, `shadow-sm`, `sr-only`, `hover:underline` and `disabled:opacity-50`. Use `bg-card`, `bg-muted`, `text-foreground`, `text-muted-foreground`, `text-accent`, `border-border` or common palette colors like `bg-blue-500`. Only a fixed subset of classes and variants exists; there is no general `dark:`, arbitrary-value or plugin support. Use `style={{ height: 220 }}` for exact or computed values.

## `@promi/runtime`: request one tool call

Declare the exact tool name in the app’s `tools` list. This is not permission. Call **once, directly in a human-activated button’s `onClick`**, before any `await`. Never call on render, in effects or timers, or from synthetic events. The host requires separate human approval for each invocation and can still deny it. Don’t collect or pass secrets.

For this example declare `tools: ["this_thread"]` on the app. The button requests counts, not conversation content.

```jsx
import { Button, Stack, Text } from "@promi/ui";
import { useTool } from "@promi/runtime";

export default function Activity() {
  const { call, pending, data, error } = useTool("this_thread");
  return <Stack>
    <Button disabled={pending} onClick={() => call({ operation: "read" })}>
      {pending ? "Waiting…" : "Read chat activity"}
    </Button>
    {error && <Text role="alert">{error}</Text>}
    {data && <Text>{data.messageCount} messages · {data.unreadCount} unread</Text>}
  </Stack>;
}
```

Only supported operations are available; declaring a tool doesn’t enable its other operations. `useTool(name)` tracks the latest call. `call(args)` resolves with the result or sets `error` (a string) and resolves `undefined`. For custom handling, `await callTool(name, args)` returns the result and **rejects** on failure. Catch errors and show them. Never automatically retry an uncertain outcome.
