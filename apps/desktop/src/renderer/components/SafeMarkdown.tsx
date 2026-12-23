import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import { memo, useMemo, type ComponentProps } from "react";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { MarkdownCode, prepareDisplayMath, prepareInlineMath } from "./MarkdownMath.js";
import { MarkdownTable, MarkdownTableCell, MarkdownTableHeaderCell } from "./MarkdownTable.js";

const REMARK_PLUGINS: ComponentProps<typeof ReactMarkdown>["remarkPlugins"] = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: false }],
];

const defaultComponents: Components = {
  code: ({ node: _node, ...props }) => <MarkdownCode {...props} />,
  pre: ({ node, children, ...props }) => {
    const code = node?.children[0];
    if (code?.type === "element" && Array.isArray(code.properties.className) && code.properties.className.includes("math-display")) return <>{children}</>;
    return <pre {...props}>{children}</pre>;
  },
  table: ({ node: _node, ...props }) => <MarkdownTable {...props} />,
  th: ({ node: _node, ...props }) => <MarkdownTableHeaderCell {...props} />,
  td: ({ node: _node, ...props }) => <MarkdownTableCell {...props} />,
};

const mergedComponentsCache = new WeakMap<Components, Components>();

function resolveComponents(overrides: Components | undefined): Components {
  if (!overrides) return defaultComponents;
  const cached = mergedComponentsCache.get(overrides);
  if (cached) return cached;
  const merged: Components = { ...defaultComponents, ...overrides };
  mergedComponentsCache.set(overrides, merged);
  return merged;
}

// Keep a possible catalogue key on the parser side only. Never put a custom
// protocol in href/src (including when a consumer uses the default components).
const referenceKeys = new WeakMap<object, string>();
export function markdownReferenceKey(node: object | undefined) {
  return node && referenceKeys.get(node);
}
const sanitizeUrl: UrlTransform = (value, key, node) => {
  const safe = defaultUrlTransform(value);
  if (!safe && key === "href" && node.tagName === "a" && value.includes("://")) {
    referenceKeys.set(node, value);
  }
  return safe || undefined;
};

/** CommonMark/GFM parsing owns incomplete fences during streaming. Raw HTML is always escaped;
 * the default URL transform rejects script protocols. No rehype-raw or unsafe URL override. */
export const SafeMarkdown = memo(function SafeMarkdown({
  children,
  components: overrides,
}: {
  readonly children: string;
  readonly components?: Components;
}) {
  const prepared = useMemo(() => prepareInlineMath(prepareDisplayMath(children)), [children]);
  const resolvedComponents = resolveComponents(overrides);
  return <ReactMarkdown
    remarkPlugins={REMARK_PLUGINS}
    urlTransform={sanitizeUrl}
    components={resolvedComponents}
  >{prepared}</ReactMarkdown>;
});
