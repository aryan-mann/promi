# Dictation

In **Settings → Voice**, choose **Off**, **Local** or **Cloud** under **Speech to text**.
**Text to speech** is independent: choose Browser or Local (Kokoro), then a voice and speed for Kokoro.

## Local dictation

1. Select **Local**. VoxNexus transcribes English on the computer running Promi, without a transcription key. A phone sends the recording to that computer, not to a third-party transcription service.
2. Follow **Accept the model terms** on Hugging Face. Use the same account to create a fine-grained access token with read access to public gated repositories you can access. No write permission is needed.
3. In **Settings → Access & safety → Vault → Add key**, choose the **Hugging Face** preset, or add a key directly in Voice. Enter the token only in the private Vault form, never in chat. Saving the key does not approve a download.
4. Choose that saved key under **Hugging Face key** in Voice. This approves just the four pinned VoxNexus downloads at huggingface.co. Click **Download · 30 MB**. Promi verifies the files and prepares Python 3.12 and speech libraries with `uv`. Setup needs `uv` installed and internet access. After installation, transcription runs offline even with the Vault locked.

If you already have the model, **Already have the files? → Import files** accepts the original `encoder.onnx`, `decoder.onnx`, `joiner.onnx` and `tokens.txt` together from the linked `offline-int8` folder, without a key. Choose **Reinstall** to repair a broken installation.

Switching modes preserves your cloud service and key selection. **Words to spell right** and **Send right away** apply to either engine. Sending the transcript is still a normal chat message to your selected chat model.

## Cloud dictation

1. Choose **Cloud**, then a **Voice engine**: Cohere, Deepgram, Groq, OpenAI or OpenRouter. Groq
   and OpenAI also offer a choice of **Model**.
2. Choose its **API key** from the [Credentials Vault](promi://features/vault.md). Save the key
   there first if needed; compatibility tags such as `cohere.api_key` help it appear first. Choosing
   a key approves it for that service's exact address only. Picking another service needs a new
   choice.
3. Pick the **Spoken language** and, optionally, **Words to spell right**.

You can also ask **“Set up dictation with Cohere.”** Promi changes `core.voice` through `settings`
(`kind: "update"`) after confirmation, then points to Settings → Voice to choose the key. Never
collect a raw key in chat or an ordinary form. No environment variable is used.

OpenRouter forwards audio to an upstream provider; choosing it does not pin that provider or its
retention. A **Custom** service saved before Voice was part of Promi keeps working and is shown as
such; it can be replaced but not newly chosen.

## Using it

When the engine is ready, hold the waveform button to dictate without sending. Release to append
on desktop or insert at the cursor on a phone. Click or tap instead to open **Voice mode**, then
hold Space (or **Talk** on a phone) to speak. Voice mode sends what the user says right away, so Promi asks once
first; turn that off again with **Send right away** in Settings → Voice. Recordings are at most five
minutes; silence and steady noise are skipped rather than uploaded.

## Settings

`core.voice`: `dictation` (on/off), `localDictation` (true for VoxNexus; false or absent for cloud), `provider`, `model`, `localVoice`, `voice` and `speed`.
`core.dictation`:

- **Language** (`language`): an ISO 639-1 code such as `en` (the default), `fr` or `ja`. Cohere
  accepts 14 languages; the others take the broader list Settings offers.
- **Words to spell right** (`vocabulary`): up to 200 entries `{ "text": "Supercomb",
  "soundsLike": ["super comb"] }`. Promi applies them to the transcript itself; they are not sent
  to the service. Updates replace the whole list.

Changes apply to the next recording without Reload.

## Privacy

The browser or operating system asks for microphone permission when the user first records. Audio
goes from the browser to Promi. Only Cloud forwards it to the selected service with its key. Promi keeps
the temporary recording only while it is transcribed; retention at the service depends on that
service. Cancelling can't retract an upload already sent.

Settings saved when Voice was a plugin were carried over once. "Auto" (environment-key discovery)
is gone: choose a service and a Vault key instead.

## When it doesn't work

- **No Voice mode button**: open Settings → Voice and check that dictation is on. Check the model is installed for Local or the selected key is ready for Cloud.
- **Cloud key warning or transcription error**: unlock the Vault, or choose the key again for the current
  service.
- **Microphone access blocked**: allow the microphone for Promi's address in browser site settings
  or the operating system's privacy settings.
- **Secure connection required**: browsers allow microphone access over HTTPS or on the same computer.
