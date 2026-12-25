# Showing things in a reply

Prefer Markdown for prose and simple tables. For an inline display, call `promi_ui` directly. Do not print the call as prose or emit XML. Explain the result in surrounding prose, not a duplicate tool summary.

| Need | Surface |
| --- | --- |
| Local pictures, files, or a small layout | [Native display nodes](promi://features/message-ui.md) |
| A gallery, timeline or recurring display | `type: "list"`, then `describe` a [preset](promi://apps/presets.md) |
| Interactive explanation, chart or prototype | [JSX app](promi://apps.md) or a self-contained HTML file |
| A document to keep editing | Link it or open it in Canvas |
| A non-secret answer required this turn | `ask_questions`, not an app |

A display does not send a message, submit a form or pause the model. Never request passwords, tokens or sign-in codes. Use Settings for authentication. If the tool is unavailable, use text and ordinary links.
