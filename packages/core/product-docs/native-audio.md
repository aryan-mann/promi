# Dictation and spoken replies

Dictation and spoken replies are part of Promi, in **Settings → Voice**. Choose Local and [download or import VoxNexus](promi://configs/dictation.md) for English transcription on the Promi computer, or choose Cloud and a service with its Vault key. Local never falls back to cloud. For cloud transcription, choosing a service or key never records or probes a paid endpoint. Ordinary dictation inserts text for review. Voice mode needs separate permission to send; turn it off with **Send right away** in Settings → Voice. Sending still creates an ordinary chat message.

Keys belong in the private Credentials/Vault flow, never chat or ordinary configuration. Approve the exact destination. Changing a selected destination/key may require another approval; failed or revoked selections never silently fall back to another provider. OpenRouter routes onward to its upstreams and cannot promise upstream pinning here.

Local voice output is separate from transcription. It downloads a verified speech model and may install its pinned worker dependencies only after an explicit local-voice opt-in and use. Browser/device voice remains available without that download.

Cancelling prevents an unaccepted late transcript from being inserted or sent, but cannot recall already uploaded audio. [Dictation](promi://configs/dictation.md) lists the services and settings.
