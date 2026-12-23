import { readFileSync, appendFileSync } from "node:fs";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
const original = globalThis.fetch;
const definitions = { anthropic: anthropicProvider().getModels()[0], openai: openaiProvider().getModels()[0] };
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === "pi.dev") {
    const provider = url.pathname.split("/").at(-1);
    appendFileSync(process.env.PROMI_CATALOG_EVIDENCE, JSON.stringify({ provider }) + "\n");
    const mode = readFileSync(process.env.PROMI_CATALOG_MODE, "utf8").trim();
    if (mode === "slow") await new Promise(resolve => setTimeout(resolve, 300));
    if (mode === "partial" && provider === "anthropic") return new Response("PRIVATE-CATALOG-FAILURE", { status: 400 });
    const baseline = definitions[provider];
    if (!baseline) return new Response(null, { status: 404 });
    return Response.json({ models: mode === "initial" ? [] : [{ ...baseline, provider,
      id: `fixture-${provider}-new`, name: `New ${provider} catalogue model` }] }, {
      headers: { "last-modified": "Fri, 01 Jan 2100 00:00:00 GMT", etag: `"${mode}"` },
    });
  }
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") throw new Error("External network disabled in catalogue fixture");
  return original(input, init);
};
