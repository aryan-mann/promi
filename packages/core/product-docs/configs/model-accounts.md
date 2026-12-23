# Model accounts

Use Settings → Models → Providers & models for private API-key entry and supported account sign-in. Never ask for keys, authorization codes or redirect URLs in chat or model-returning question forms. The pending Settings flow sends its input directly to the host authentication client, returning only connection status.

Sign-in and model choice are separate. Connecting does not choose a model or override an explicitly disabled provider. Reload resources applies changed credentials/extensions to existing chats at the safe boundary. Cancel stops a pending login. Disconnect removes locally stored credentials; it does not revoke server-side access, unset environment credentials or change billing. Stored credentials can take precedence over environment keys.

## Anthropic

Connect uses Anthropic’s native copy-code sign-in. Paste the code into the pending Settings field. You can also save an Anthropic API key there.
