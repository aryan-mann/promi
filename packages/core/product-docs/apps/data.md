# Interactive tables and sortable lists

Use `DataTable` to explore records and `SortableList` to change their order by hand. Both are named exports from `@promi/ui`. You can also import them individually from `@promi/ui/table` and `@promi/ui/sortable` as below. No extra setup or network access is needed.

## Filter, sort and page through rows

```tsx
import { DataTable } from "@promi/ui/table";

export default function App() {
  const rows = [
    { name: "Sketch", minutes: 20 },
    { name: "Review", minutes: 5 },
    { name: "Write", minutes: 15 },
  ];
  return <DataTable aria-label="Activities" rows={rows} pageSize={2} columns={[
    { key: "name", label: "Activity" },
    { key: "minutes", label: "Time", render: row => `${row.minutes} min` },
  ]} />;
}
```

Give each column a unique `key` matching a field on the row. `label` defaults to the key. Filtering and sorting use the raw fields, not the output of `render(row)`. Keep amounts numeric, for example, and add units only when rendering. Search checks all displayed fields across all pages, ignoring case. Press a header to sort ascending, descending, then return to input order. The default page size is 10. For static markup use [Table](promi://apps/libraries.md) instead.

## Reorder items

```tsx
import { useState } from "react";
import { SortableList } from "@promi/ui/sortable";

export default function App() {
  const [items, setItems] = useState([
    { id: "a", label: "Sketch", minutes: 20 },
    { id: "b", label: "Review", minutes: 5 },
  ]);
  return <SortableList aria-label="Plan" items={items} onChange={setItems}
    renderItem={item => <strong>{item.label} · {item.minutes} min</strong>} />;
}
```

Use stable string or number IDs, unique even after conversion to text. Don't use positions as IDs. `label` names the controls and is the default content; it falls back to the ID. `renderItem(item)` can customize the content without replacing the drag handle.

Drag the handle with a mouse or touch, or use the up/down buttons. On a focused handle, press Space to pick up, use the arrow keys to move, then Space to drop or Escape to cancel. `onChange(nextItems)` receives a new array. Pass it back as `items` to keep the change. This order lives in the app, not in the source data; reopening can reset it.
