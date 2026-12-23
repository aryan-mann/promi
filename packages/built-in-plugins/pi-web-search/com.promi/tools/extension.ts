import { CredentialUnavailableError, authorizeModel, credentialFetch, registerToolModelFilters, type NativePluginFactory } from "@promi/runtime/plugins";
import { createNativeWebSearch, supportsUrlContext, type NativeWebConfig } from "./search.ts";
import { record } from "./types.ts";
import { readUrlSetting } from "./read-url.ts";

const createPlugin: NativePluginFactory = host => {
  // url_context only works where the provider reads URLs itself.
  registerToolModelFilters(host, { url_context: model => supportsUrlContext(model) });
  return createNativeWebSearch({
    async readConfig(): Promise<NativeWebConfig> {
      // The plugin's own setting is the only place a dedicated search model is chosen.
      const selected = host.settings().model;
      if (typeof selected !== "string" || !selected) return { status: "missing" };
      const slash = selected.indexOf("/");
      if (slash <= 0 || slash === selected.length - 1) return { status: "invalid", error: "Expected provider/model" };
      return { status: "configured", provider: selected.slice(0, slash), modelId: selected.slice(slash + 1) };
    },
    authorize: (api, model, ctx) => authorizeModel(host, api, model, ctx),
    assertCurrent(_api, ctx) { host.settings(); ctx.abortSignal?.throwIfAborted(); },
    readUrl: () => readUrlSetting(host.settings().readUrl),
    jinaKey: {
      saved: () => { const key = host.settings().apiKey; return typeof key === "string" && key !== ""; },
      // Promi attaches the saved key and sends this only to hosts the key allows
      // (the manifest asks for r.jina.ai); the plugin never sees the key.
      async read(api, url, ctx) {
        let response: Response;
        try {
          response = await credentialFetch(host, api, "https://r.jina.ai/", { method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify({ url }), signal: AbortSignal.timeout(45_000) }, ctx);
        } catch (error) {
          ctx.abortSignal?.throwIfAborted();
          if (error instanceof CredentialUnavailableError || (error instanceof Error && error.name === "CredentialUnavailableError")) {
            return { status: "key-unavailable", reason: (error as CredentialUnavailableError).status };
          }
          return { status: "failed" };
        }
        if (!response.ok) { await response.body?.cancel().catch(() => {}); return { status: "failed" }; }
        try {
          const content = record(record(await response.json()).data).content;
          return typeof content === "string" ? { status: "ok", content } : { status: "failed" };
        } catch { ctx.abortSignal?.throwIfAborted(); return { status: "failed" }; }
      },
    },
  });
};
export default createPlugin;
export { createPlugin };
