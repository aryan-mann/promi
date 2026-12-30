# Voice mode

Part of [Chats](promi://features/chats.md). Its settings are described in [Dictation](promi://configs/dictation.md).

**Hold the waveform button while voice mode is off to dictate without sending.** Wait for the recording timer, speak, then release. On desktop, dictation appends to the end of your draft, even when text is selected. On a phone, it inserts at the cursor or replaces the selection. Slide left and release, or press **Esc** while holding, to discard it. Quick dictation never sends, interrupts a reply or turns on spoken replies, even with **Send right away** enabled. Click or tap the waveform briefly to open voice mode.

Voice mode is for talking with Promi instead of typing. Turn it on with the waveform button beside
the message box, or type `/voice` (again to turn it off). It needs a local dictation model or a cloud transcription service and key in
**Settings → Voice** (or a plugin's dictation [composer action](promi://plugins/composer-actions.md)),
and asks once before sending what it hears. Voice is off by default.

- Hold **Space** to talk and let go to send. On a phone, hold **Talk**, or tap it to start and tap
  again to send. Space talks when the cursor isn't in a text field, or is in an empty message box.
  Once the box has text, Space types, and the voice bar says to click outside the box to talk. A
  quick Space tap records nothing.
- The reply is read aloud sentence by sentence while it is written, with a waveform in the voice
  bar. Code blocks, tables and links are summarized or skipped rather than read out.
- Press Space (or Talk) while Promi is thinking or speaking to interrupt it and start talking. The
  stop button and **Esc** stop it without talking.
- Promi tells the assistant when voice mode starts, so it answers the way people talk: short
  spoken paragraphs, without lists, tables, code or links, offering to write things out when they
  need it. The first message after voice mode ends tells it to go back to writing. Neither note is
  shown in the chat.
- The eye button hides reply text while voice mode is on; this choice is kept on the device.
- Open **…** at the bottom right of a reply and choose **Say out loud** to hear it read aloud,
  with or without voice mode on. Choose **Stop speaking** above the message box or press **Esc**
  to stop playback. In voice mode the stop button is on the voice bar. Reading a reply replaces
  whatever was being said, including a reply still being written.
- On first entering voice mode, choose **Download and use** for local speech, or **Use browser
  voice**. Local speech needs `uv` and downloads about 120 MB of model files plus required Python
  dependencies. Declining downloads nothing and uses the browser/device voice (availability varies).
  Local speech is the recommended default, but the download still needs your approval. Existing
  saved choices are respected; switch later with **Text to speech → Local** in Settings → Voice. This
  download choice is separate from permission to send what you say.
- **Settings → Voice** holds both halves: **Speech to text** (local VoxNexus or a cloud service) and **Text to speech** (local Kokoro or your browser). The voice button appears once the selected engine is ready. The readiness check never contacts a cloud provider. If local speech output is off or unavailable, Promi uses the browser’s voice. **Say out loud** works without dictation. Local dictation never falls back to a cloud service.
