# Editable designs in Canvas

Use one `name.artifact.tsx` file when the user wants to compare designs, tune them visually or leave [element comments](promi://features/design-reviews.md). Write the actual TSX in an authorized location and open it **as a file** in Canvas, not as an inline `promi_ui` app. Link the absolute path. For ordinary JSX, Promi libraries or tool approvals, use a [regular app](promi://apps.md) instead.

For a single interactive view, default-export a function. Expose useful controls with one `useOptions` call in its root:

```tsx
import { useOptions } from '@artifacts/options';

export default function Header() {
  const { title, size, accent } = useOptions({
    title: 'Notes', size: { value: 48, min: 24, max: 72, step: 1 }, accent: '#35452B',
  });
  return <h1 data-designId="heading" data-designTitle="Page title" style={{ fontSize: size, color: accent }}>{title}</h1>;
}
```

Strings, numbers and booleans create controls. A six-digit hex color gives a color picker; a list of strings gives a choice. For several boards, use named exports and static setup. Here both boards share one accent prop but have separate heading controls:

```tsx
import { useOptions } from '@artifacts/options';

export function Header({ accent }: { accent: string }) {
  const { title } = useOptions({ title: 'Notes' });
  return <h1 style={{ color: accent }}>{title}</h1>;
}
export const setup = {
  options: { accent: '#35452B' },
  boards: [Header, { component: Header, id: 'phone', title: 'Phone',
    width: 390, height: 844, options: { title: 'Inbox' } }],
};
```

- Use `pages: [{ title: 'Drafts', boards: [...] }]` instead of `boards` for pages. Keep `setup` literal except for component references. Use unique, stable board IDs. Preserve saved overrides (`setup.values`, board `options` or single-view `setup.defaults`) when revising the file.
- Keep the entire file within 32,768 characters and 32 boards. Use named imports from `react`, `@artifacts/options`, `@artifacts/ui` or `@artifacts/theme` only. Use simple HTML elements and inline styles, not external assets, SVG, browser APIs or relative imports. There is no network, file, storage or tool access. React state is temporary.
- Add `data-designId` and `data-designTitle` to give an element a stable name and a readable label for comments. These are optional. Keep IDs unique within a board and preserve them across edits. A click inside a labeled group selects the nearest marked element.

## Editing and feedback

In the browser, use the bottom toolbar and inspector to explore the design. **More file actions → Edit file** opens the source. Choose **Save changes** to write the draft; switching views doesn't save it. The file-based desktop app offers source editing only.

On a phone, drag to pan and pinch to zoom, even in comment mode. **Fit all** resets the view. Use **Move boards** to move or resize a board, or **Interact** to try its controls. Expand the panel for more room.

Choose the comment tool in the bottom bar and select an element. On phones, tap a pin or the comment count to open discussions and tap outside to dismiss. **Save comment** works on an unsaved draft: it records which version you saw, not a copy of your edits. Save the file too if you want someone to see those changes. Comments on another version may be outdated.

**Send comments** in the file header sends one message directly to the current chat with references to all open discussions for this file. It leaves your composer draft, Picks and unsaved design untouched. Look for the comment count and filename in chat. For reading and replying, follow [Design comments](promi://features/design-reviews.md).
