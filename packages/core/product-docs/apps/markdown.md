# Markdown inside a JSX app

Use the named `Markdown` component from `@promi/ui/markdown` for formatted text alongside app controls. Pass a single string as `children`; `className` is optional. No stylesheet import or configuration is needed.

```jsx
import { Markdown } from "@promi/ui/markdown";

export default function App({ args }) {
  const notes = String.raw`## Area of a circle

For radius \(r\), the area is:

\[
A = \pi r^2
\]

| Radius | Area |
| ---: | ---: |
| 1 | 3.14 |
| 2 | 12.57 |`;
  return <Markdown className="text-sm">{args.notes ?? notes}</Markdown>;
}
```

- CommonMark and GitHub-style Markdown include headings, lists, blockquotes, tables, strikethrough, read-only task lists and code fences. Code is shown as text, not executed. Wide tables, code blocks and display equations scroll horizontally.
- Use `\(x^2\)` for inline math. Put `\[ … \]` or `$$ … $$` on a line of its own for display math. `String.raw` preserves backslashes in a JavaScript template literal. Single dollar signs stay literal, including prices like `$5`. Equations over 10,000 characters or 100 lines fall back to text. KaTeX styles and fonts are bundled locally.
- Links show their label without navigation. Images show their alt text only. To display an approved local image, place the [Image component](promi://apps/libraries.md) beside the Markdown and declare its path in the app’s `images` list.
- Raw HTML is ignored. No custom parser plugins, chat references, tool calls or file lookups are available through Markdown. For interactive content, compose React controls alongside it rather than embedding HTML in the string.
