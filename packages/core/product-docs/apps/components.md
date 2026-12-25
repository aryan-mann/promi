# Reusable components

The `directory` from `promi_ui` list is the current profile’s apps folder. Only create files there when you have write permission. Discovery is not a trust grant. If unavailable, keep the component in a one-off file in the workspace instead. Do not change launcher files.

Save `components/Delta.tsx`:

```tsx
import { Badge } from "@promi/ui";
export function Delta({ value }) {
  return <Badge tone={value < 0 ? "danger" : "success"}>{value}%</Badge>;
}
```

Then import it in a [preset](promi://apps/presets.md) or app:

```tsx
import { Delta } from "@promi/components/Delta";
export default function App({ args }) { return <Delta value={args.percent} />; }
```

Use top-level `.tsx` files, no symlinks. Names start with an ASCII letter and use letters, digits, hyphens or underscores, up to 80 characters. Match case exactly. Imports omit the extension. Components receive ordinary React props and have the same sandbox limits as the app. Reload the view to use edits. See the [library](promi://apps/libraries.md) for built-ins.
