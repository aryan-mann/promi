import { memo, useMemo } from "react";
import { segmentChatContent } from "../chat-content-segments.js";
import { ChatMarkdownSource } from "./ChatMarkdownSource.js";
import { XmlContent } from "./XmlContent.js";

/** Opaque context cards and prose only; deliberately never re-enters the native UI parser. */
export const ChatContent = memo(function ChatContent({ children }: { children: string }) {
  const segments = useMemo(() => segmentChatContent(children), [children]);
  return segments.map((segment, index) => segment.kind === "markdown"
    ? <ChatMarkdownSource key={`markdown-${index}`}>{segment.source}</ChatMarkdownSource>
    : <XmlContent key={`xml-${index}`} block={segment.block} />);
});
