import { memo, useMemo } from "react";
import { parseMessageUi } from "@promi/protocol";
import { ChatContent } from "./ChatContent.js";
import { MessageUiContent } from "./MessageUiContent.js";
import type { MessageUiOrigin } from "./MessageUiView.js";
export { isExternalChatLink, localFilePath, prepareChatMarkdown } from "./ChatMarkdownSource.js";

export const ChatMarkdown = memo(function ChatMarkdown({ children, origin }: { children: string; origin?: MessageUiOrigin }) {
  // The authoritative scanner ignores fenced examples. No query/UI layer is mounted for examples.
  const native = useMemo(() => /<promi:(?:ui|html|images?)\b/u.test(children) && parseMessageUi(children, [], origin?.streaming ?? false).length > 0, [children, origin?.streaming]);
  return native ? <MessageUiContent source={children} {...(origin ? { origin } : {})} /> : <ChatContent>{children}</ChatContent>;
});
