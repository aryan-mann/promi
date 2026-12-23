# Speech outputs

**Built-in plugins only.** Promi ignores this contribution in a plugin the user builds; this page
describes how the built-in ones behave.

A plugin can give Promi's voice mode its voice. Voice mode is built into Promi: the user turns it on
beside the message box, holds Space (or the **Talk** button on a phone) to speak, and hears the
reply read aloud sentence by sentence as it is written. Promi does the listening (with a
[composer action](promi://plugins/composer-actions.md) that has `input: "audio"`, such as
dictation), splits the reply into sentences, turns Markdown into something sayable, plays the audio,
and stops it when the user interrupts. The plugin only turns one sentence into audio.

First entering voice mode offers **Download and use** for local voice, or **Use browser voice**.
Local **Live voice** uses Kokoro on the Promi server: about 120 MB of model files plus required
Python dependencies, with `uv` required. Declining downloads nothing and uses browser/device
speech, whose availability depends on the device. The choice is remembered; change it in
**Settings → Voice → Local voice**. Existing explicit choices are respected without
asking again. Closing the question saves nothing and does not enter voice mode.
Without an enabled speech output, voice mode uses the browser's own voice.

**Good for:** a local text-to-speech model such as Kokoro or Piper, or a speech service the user
already pays for.
**Ask Promi:** "Make a voice for voice mode with Piper."

## How to add it

Declare it in `plugin.json` and register its tool, hidden from the model
([code basics](promi://plugins/code.md)):

```json
"extensions": {
  "com.promi": {
    "package": "./com.promi/tools",
    "contributions": [
      { "kind": "speechOutput", "id": "voice", "label": "My voice",
        "description": "Natural local speech", "tool": "my_voice_speak" }
    ]
  }
}
```

```ts
import { Type } from "typebox";

pi.registerTool({
  name: "my_voice_speak",
  label: "My voice",
  description: "Promi calls this itself to speak in voice mode.",
  exposure: "hidden",
  executionMode: "parallel",
  parameters: Type.Object({ text: Type.String({ maxLength: 1000 }) }),
  async execute(_id, { text }, signal) {
    if (!text) {
      await getReady(); // load the model, so the first sentence is quick
      return { content: [{ type: "text", text: "Ready." }], details: undefined };
    }
    const wav = await say(text, signal); // a Buffer: 16-bit PCM mono WAV
    return {
      content: [{ type: "text", text: "Spoke one sentence." }],
      structuredContent: { audio: { mimeType: "audio/wav", data: wav.toString("base64") } },
      details: undefined,
    };
  },
});
```

- The tool gets `{ text }`: one sentence (or part of a long one) of plain text, at most 1,000
  characters. Markdown, code and links are already turned into words or left out.
- Empty `text` means "get ready": voice mode sends it when the user turns it on. Load the model
  then and return no audio.
- Return `structuredContent.audio = { mimeType: "audio/wav", data }`, base64 of a 16-bit PCM mono
  WAV at 8–48 kHz and at most 60 seconds. Anything else is refused with a plain message.
- Promi asks for the next sentences while the current one plays, so aim for well under a second per
  sentence. It aborts `signal` when the user interrupts; stop work for that sentence if you can.
- Keep a model loaded between calls, in your own process (a sidecar) if it is heavy, and stop it in
  `session_shutdown` and when it has been idle a while.
- Throw an `Error` with a plain sentence (for example "Live voice needs uv"); voice mode shows it
  and carries on with the browser voice.
- Put the voice, speed and similar choices in the plugin's own [settings](promi://plugins/settings.md)
  and read them on each call. `enabledBy` can tie the output to a boolean setting, as for pages.
- For a first-use setup question, give the contribution `setup: { title, description, confirmLabel }`
  and gate it with an `enabledBy` boolean defaulting to false. Describe download sizes and other
  requirements. Promi asks on voice-mode entry only when that setting has no saved choice and no
  other voice is selected; confirmation enables it, while **Use browser voice** keeps it off and
  points to its Settings control. Listing a setup offer never runs its tool.

## How it behaves

- Voice mode uses the first enabled speech output in plugin order.
- A newly turned-on plugin's voice works in new chats right away; in an open chat, use **Reload
  resources** in Settings → App & updates first.
- Nothing about speech is saved in the chat. Promi never sends replies to a speech output unless
  voice mode is on.
