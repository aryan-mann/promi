# Time Awareness

When enabled, Promi uses the sending browser's timezone and server-recorded message times to give the model local time and elapsed time between messages. It sends those cues separately from dialogue, leaving user and assistant message text unchanged. Assistant timing uses measured completion when available. Promi omits gaps under one second, does not invent local times when the timezone is unknown, and does not look up location. Turn it off in Settings → Plugins to stop supplying timing cues and recording new timezone metadata.
