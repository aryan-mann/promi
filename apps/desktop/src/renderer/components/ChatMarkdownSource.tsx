import { Link } from "@tanstack/react-router";
import { AppRoute } from "../../../scripts/app-routes.mjs";
import type { Components, UrlTransform } from "react-markdown";
import type { ComponentProps } from "react";
import { ReferenceLink } from "./ReferenceLink.js";
import { markdownReferenceKey, SafeMarkdown } from "./SafeMarkdown.js";
import { FileText } from "lucide-react";
import { memo, useMemo } from "react";

import { useOptionalCanvas } from "../canvas/actions.js";
import { Button } from "./ui/button.js";
import { ChatImage } from "./ChatImage.js";
// Blocked link labels cannot cause side effects through nested images, even on a miss.
function plainLabel(node: Parameters<UrlTransform>[2]): string {
  return node.children.map(child => child.type === "text" ? child.value
    : child.type === "element" ? plainLabel(child) : "").join("");
}

const markdownComponents = {
  a: ({ node, ...props }) => {
    if (props.href) return <ChatLink {...props} />;
    const uri = markdownReferenceKey(node);
    const label = node ? plainLabel(node) : "";
    return uri ? <ReferenceLink key={uri} uri={uri} label={label || uri} /> : <span>{label}</span>;
  },
  img: ({ node: _node, src, ...props }) => typeof src === "string" && src
    ? <ChatImage {...props} src={src} /> : <span>{props.alt}</span>,
} satisfies Components;

export const ChatMarkdownSource = memo(function ChatMarkdownSource({
  children,
}: {
  readonly children: string;
}) {
  const source = useMemo(() => prepareChatMarkdown(children), [children]);
  return (
    <SafeMarkdown components={markdownComponents}>{source}</SafeMarkdown>
  );
});

function ChatLink({ href, children, ...linkProps }: ComponentProps<"a">) {
  const canvas = useOptionalCanvas();
  if (href?.startsWith("?chat=") && !/[&#]/u.test(href)) {
    const chat = new URLSearchParams(href).get("chat");
    if (chat && chat.length <= 256) return <Link to={AppRoute.Chat} search={{ chat }}>{children}</Link>;
  }
  const path = localFilePath(href);
  if (!path) {
    const external = isExternalChatLink(href);
    return (
      <a
        {...linkProps}
        href={href}
        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      >
        {children}
      </a>
    );
  }
  if (!canvas) {
    return (
      <span className="chat-local-file-link unavailable" title={path}>
        <FileText aria-hidden="true" />
        {children}
      </span>
    );
  }
  return (
    <Button unstyled
      type="button"
      className="chat-local-file-link"
      title={path}
      onClick={() => canvas.openPath(path)}
    >
      <FileText aria-hidden="true" />
      {children}
    </Button>
  );
}

/**
 * The Markdown URL sanitizer rejects file: as a navigation protocol. Convert only Markdown
 * destinations with an empty or localhost file host; the rendered link is handled in-app.
 */
export function prepareChatMarkdown(source: string): string {
  const links = source.replace(
    /(\]\()(file:\/\/(?:localhost)?(\/[^)\s]+))(?=\))/gi,
    (_match, opening: string, _url: string, path: string) => `${opening}${path}`,
  );
  return links;
}

export function isExternalChatLink(href: string | undefined): boolean {
  return Boolean(href && /^(?:https?:)?\/\//i.test(href));
}

export function localFilePath(href: string | undefined): string | undefined {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return undefined;
  const path = href.replace(/#L\d+(?:-L?\d+)?$/i, "");
  try {
    // Decode the name (including # and ?), never turn an encoded slash into a new path segment.
    return decodeURIComponent(path.replace(/%2f/gi, escape => `%25${escape.slice(1)}`));
  } catch {
    return path;
  }
}
