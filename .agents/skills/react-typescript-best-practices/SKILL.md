---
name: react-typescript-best-practices
description: React 19 and strict-TypeScript rules for the Promi renderer, covering component composition instead of prop drilling, leaf-owned TanStack Query data access, effect discipline, and layout pitfalls. Use when writing, reviewing, or refactoring anything under apps/desktop/src/renderer, when a component's prop list or file length is growing, when adding a query or mutation, or when a UI control looks misaligned.
---

# React + TypeScript in the renderer

The renderer is React 19.3 (stable, no canary APIs), TypeScript 7.0 with `strict` plus
`noUncheckedIndexedAccess` and `verbatimModuleSyntax`, TanStack Query for app HTTP, Base UI and
source-owned shadcn components in `components/ui/`, Tailwind v4 utilities alongside hand-written CSS
in `styles.css`, and Lucide icons.

Read the rule file for the area being changed. Each one is short and carries correct/incorrect pairs
taken from this codebase.

| Rule | Read it when |
| --- | --- |
| [rules/composition.md](rules/composition.md) | A prop list is growing, a component mixes unrelated features, or a boolean prop is about to be added |
| [rules/data-access.md](rules/data-access.md) | Deciding which component owns server state, or passing a callback down more than one level |
| [rules/tanstack-query.md](rules/tanstack-query.md) | Writing a query, mutation, selector, or cache invalidation |
| [rules/react-19.md](rules/react-19.md) | Reaching for `forwardRef`, `useContext`, `memo`, or `useEffect` |
| [rules/typescript.md](rules/typescript.md) | Writing a cast, an index access, a union, or a cross-process type |
| [rules/ui-and-layout.md](rules/ui-and-layout.md) | Positioning a control, sizing a hit target, or picking a colour |

## The checks that catch most problems

1. **Count the props.** More than about six on a product component means it is doing more than one
   job, or its parent is holding state that belongs closer to the leaf.
2. **Follow the callback.** If a handler is passed down only to be called, the child should own the
   mutation instead. The parent should not be a switchboard.
3. **Name the boolean.** `busy` that means "not connected, or loading, or reconnecting" hides three
   different user-facing situations behind one disabled button.
4. **Ask what re-renders.** A streaming transcript re-renders on every delta. Anything on that path
   needs a stable identity; anything off it does not need `memo`. A component reading app state needs
   a stable `select`, or one snapshot re-renders everything.
5. **Look for a cast.** `as` next to a query's `enabled` flag means the query should have used
   `skipToken`.

## Non-negotiables

- Use [isolated verification](../../../docs/development/verification.md#approval-boundaries) without asking. Never launch or restart a live instance just to verify a change.
- Validate everything crossing a process boundary with the Zod schemas in `@promi/protocol`,
  at the boundary only. Inside the renderer, use the parsed types.
- User-visible strings describe what the user can do, never how the app is built. No mention of Pi,
  the core, sessions, runtimes, snapshots, or tokens in the UI.
- Do not grow the preload API. The renderer's only Electron capability is the core connection.

## Reviewing versus writing

When reviewing, report findings as `file:line` with the rule name and the smallest fix, ordered by
impact. Do not rewrite the surrounding style; match the file's existing conventions, comment
density, and naming.
