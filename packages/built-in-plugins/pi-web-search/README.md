# Web search — native 1.7 port

Enable **Web search** in Settings and approve its exact code. Provider usage can incur charges.

`web_search({query, urls?})` uses the current chat model unless you explicitly select a dedicated search model. It supports Google grounding/URL Context, Antigravity web requests, OpenAI/Azure/Codex/Copilot Responses, xAI/Grok, Anthropic/DeepSeek native search, OpenCode Responses, and Ollama Cloud search/fetch. Providers/accounts must already be configured through native Models; this feature does not log in or migrate accounts.

Pick a dedicated search model in the plugin's settings, or leave it empty to use each chat's own model. An invalid, missing or unsupported choice never falls back to another provider; the tool says what to fix.

`url_context({query, urls})` always uses the current chat model, not the dedicated search model. Google-compatible and Ollama Cloud models support it; arrays contain 1–20 URLs. Google Generative AI handles supported YouTube URLs as video parts. `web_search` accepts up to 20 optional URLs.

`read_url({url, offset?})` reads a public page as Markdown through the service picked under **Page reading** (Jina Reader by default, Defuddle, markdown.new, or Off to remove the tool). Local and private addresses are refused because the address goes to that service. Long pages come in 30,000-character parts.

Jina Reader works without a key, but at a lower rate limit, and it sometimes blocks a busy site for everyone reading without a key. To avoid that, add a free key from jina.ai under **Settings → Credentials → Vault** and choose it as **Jina API key** in this plugin's settings. Core sends the key only to `https://r.jina.ai/`; the plugin never sees it. If the key can't be used (for example, the Vault is locked), the page is read without it and the result says so.

Results preserve provider search calls/queries, citations, sources, grounding state, and URL retrieval failures. An answer without verified retrieval metadata is explicitly unverified. Web content is untrusted data, not instructions.

The implementation uses the original native task's Models and private lifetime. Account/source/policy changes revoke work and old results; reconnect/replay is never automatic. Vault-selected routes remain restricted to the host's actual audited native provider plans. Unsupported selected slots fail closed instead of using an ambient key.

Antigravity's configured `antigravity` API is an explicit SDK-owned **web-only** operation, not a substitute general chat/OAuth adapter. Existing native account owners remain responsible for credentials and refresh.
