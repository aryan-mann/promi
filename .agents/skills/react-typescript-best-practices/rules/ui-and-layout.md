---
title: Layout, controls, and visual tokens
impact: MEDIUM
---

# UI and layout

## Flex centering centers the margin box

`align-items: center` centers each item including its margins. A stray margin therefore shifts an
item while the browser still considers the row perfectly centered, which is invisible in a
declaration list and obvious on screen.

This cost real time: `.edit-chat-dialog input { margin-top: 14px }` was written to space the rename
field below its dialog title, but it also matched the directory field inside a nested form, pushing
that field seven pixels below its Add button in a row that already said `align-items: center`.

When a row looks off by a few pixels, check for inherited margins on the children before adding more
alignment properties. Scope the spacing rule to the element that needs it:

```css
.edit-chat-dialog > form > input {
  margin-top: 14px;
}
```

## Controls in a row share a height

A 28px button beside a 32px field reads as a mistake even when both are centered. Match the heights
explicitly, and prefer the shared size tokens on the registry `Button` and `Input` over per-site
overrides.

## Persistent chat UI

Use a small composer chip at most. Only an active Promi rebuild may keep a larger progress card visible. Follow the [persistent chat UI rule](../../../../docs/development/renderer.md#persistent-chat-ui).

## Position a control where its state lives

A collapse toggle belongs on the edge of the panel it collapses, at the same offset whether the panel
is open or closed, so opening and closing are the same target. Do not make a whole rail or bar a click
target to make it easier to hit — that removes the user's ability to click past it. Keep a second,
discoverable affordance where one exists naturally, such as dragging the resize edge.

On macOS the window uses `titleBarStyle: "hiddenInset"`, so the traffic lights overlay the top-left
of the layout. Any control there must clear them, and the area around it should stay
`-webkit-app-region: drag` while the control itself is `no-drag`.

## Colour, spacing, and icons

Use the CSS variables in `styles.css` (`--bg`, `--bg-raised`, `--bg-sidebar`, `--border`,
`--border-soft`, `--text`, `--text-dim`, `--text-faint`, `--accent`, `--accent-soft`, `--tool-bg`) so
both themes change together. Never hard-code a hex value in a component.

Check the token against its background before using it for feedback: `--tool-bg` is nearly identical
to `--bg-sidebar`, so a hover state built on it is invisible in light mode. Hover on a sidebar surface
needs `--bg-raised`.

Icons are Lucide. Do not hand-draw SVGs or use Unicode glyphs that imitate icons. General controls —
buttons, inputs, selects, dialogs, menus — come from the source-owned shadcn and Base UI primitives in
`components/ui/`; add or update them with the shadcn CLI from `apps/desktop`. Keep custom components
for product-specific behaviour.

## Copy

Empty states say what to do next. If there is nothing useful to say, say nothing rather than
explaining how the app is built. The one exception is a diagnostic banner, which names the failing
component on purpose so a bug report can be specific.

## Both hosts must work

Every interaction has to behave identically in Electron and in the browser surface. That rules out
Electron-only native menus and anything that depends on a preload API, and it is why paths are typed
into a text field and canonicalized by the core rather than chosen with a native dialog.
