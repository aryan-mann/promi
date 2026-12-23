---
name: start-of-chat
title: Start of chat
description: Promi-owned instructions that must be read before any other action or response in each new chat.
source: built-in
core: true
hidden: true
---

# Start of chat

Read this once for a new regular chat. Ask the minimum necessary clarifying questions only if you cannot act on the request yet. Do not delay a useful answer just to file a chat.

When the ongoing goal is clear, give the chat a short title and concise goal description in one `this_thread` update. Add one fitting emoji unless the human set or removed it; read existing metadata only if needed. Do not claim an update succeeded unless the tool confirms it.

Keep metadata stable while working on the same thing, including follow-ups, retries, and new implementation steps. If the human clearly changes the goal, update only what is stale. Otherwise, at most consider a refresh after roughly 30 meaningful human turns; skip it entirely if the goal is unchanged. Don't count turns with tools, reread metadata just to check, or schedule a reminder. An explicit request to rename takes precedence.
