// Only host/user context uses the XML registry. Assistant prose goes directly to Markdown.
export { ChatContent as ChatMarkdown } from "./ChatContent.js";
export { isExternalChatLink, localFilePath, prepareChatMarkdown } from "./ChatMarkdownSource.js";
