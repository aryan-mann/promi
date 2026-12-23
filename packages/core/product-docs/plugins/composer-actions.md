# Composer actions

**Built-in plugins only.** Promi ignores this contribution in a plugin the user builds; this page
describes how the built-in ones behave.

A plugin can add buttons beside the composer's send button. Each button gives one of the plugin's
tools some input and puts the answer in the message box. Promi draws the button, collects the input,
calls the tool on the server and applies the answer; the plugin only writes the tool. Dictation is
a composer action: Promi records, skips silence, and the plugin turns the recording into text.
Promi's own dictation (Settings → Voice) is one; a plugin can offer another speech service the same way.
An `audio` action gets no button of its own: it is the transcriber behind the **Voice mode** button,
the composer's one way to speak.

**Good for:** dictation with a speech service, "Make concise" or "Translate" on the selected text,
"Insert snippet" or "Insert date", "Describe this image", "Summarize this file".
**Ask Promi:** "Make a composer button that tidies the selected text."

## What it can take and do

| `input` | What Promi collects |
| --- | --- |
| `none` | Nothing; just the tap. |
| `selection` | The selected text, or the whole draft when nothing is selected. |
| `audio` | A recording from the microphone, made through voice mode (Promi skips silence). No separate button. |
| `file` | A file the user picks; `accept` limits the types (`.csv`, `application/pdf`). |
| `image` | An image the user picks or, on a phone, takes. |

| `result` | What Promi does with the tool's text |
| --- | --- |
| `insert` | Puts it at the caret. |
| `replace` | Replaces the selection, or the whole draft when nothing is selected. |
| `send` | Sends it as a message from the user. Promi asks the user once per plugin first. |

Insert and replace leave the text for the user to edit and send. Prefer them; use `send` only when
sending straight away is the point.

## How to add it

Declare the action in `plugin.json` and register its tool, hidden from the model
([code basics](promi://plugins/code.md)):

```json
"extensions": {
  "com.promi": {
    "package": "./com.promi/tools",
    "contributions": [
      { "kind": "composerAction", "id": "tidy", "label": "Tidy text", "icon": "wand",
        "description": "Collapse extra spaces in the selection",
        "input": "selection", "tool": "my_plugin_tidy", "result": "replace" }
    ]
  }
}
```

```ts
import { Type } from "typebox";

const draft = Type.Object({ text: Type.String(), selectionStart: Type.Integer(), selectionEnd: Type.Integer() });

pi.registerTool({
  name: "my_plugin_tidy",
  label: "Tidy text",
  description: "Promi calls this itself for the Tidy text button.",
  exposure: "hidden",
  parameters: Type.Object({
    action: Type.String(),
    draft,
    input: Type.Object({ kind: Type.Literal("selection"), text: Type.String() }),
  }),
  async execute(_id, { input }) {
    const text = input.text.replace(/\s+/g, " ").trim();
    return { content: [{ type: "text", text }], structuredContent: { text }, details: undefined };
  },
});
```

- The tool always gets `{ action, draft, input }`: the action's `id`, the message box
  (`{ text, selectionStart, selectionEnd }`) and the input:
  - `none`: `{ kind: "none" }`
  - `selection`: `{ kind: "selection", text }`
  - `audio`: `{ kind: "audio", path, mimeType: "audio/wav", seconds, language, hints }`, a
    temporary 16 kHz mono WAV of up to five minutes. `language` is the user's choice in Settings →
    General → Dictation, from your `languages`; `hints` are names to spell right with what they
    sound like (`[{ text, soundsLike }]`). Pass them to the service, or fix the text afterwards.
  - `file` and `image`: `{ kind, path, name, mimeType, size }`, a temporary copy of up to 20 MB.
- Temporary files are removed as soon as the tool returns.
- Return the text in `structuredContent.text` or as text content. Empty text changes nothing.
- Throw an `Error` with a plain sentence for problems such as a missing API key: Promi shows it
  under the message box. Promi gives up after 90 seconds.
- Keep secrets in the environment or Pi's provider keys, never in the result.
- `icon` is one of `mic`, `sparkles`, `wand`, `scissors`, `quote`, `file`, `image`, `paperclip`,
  `clipboard`, `languages`, `calendar`, `clock`, `text`, `list`, `zap`, `smile`, `code`, `search`,
  `bot`, `pen`. `enabledBy` can tie the button to a boolean setting, as for pages.

## How it behaves

- Buttons appear in plugin order, leaving out `audio` actions. A phone shows two and a wider window
  three; the rest go in a **More actions** menu.
- A newly turned-on plugin's buttons work in new chats right away; in an open chat, use
  **Reload resources** in Settings → App & updates first.
- The microphone is asked for only when the user talks in voice mode, and only while an audio action exists.
- An unknown `input` or `result` skips that action with a plugin problem; the plugin's other
  actions still load.
- The user can revoke a plugin's permission to send in Settings → Plugins → the plugin → Access.
