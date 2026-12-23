// Network-boundary fixture only. The real plugin, host and Pi loader are unchanged.
import { appendFileSync, readFileSync } from "node:fs";
const original = globalThis.fetch;
const contracts = {
  "https://dictation.example/v1/audio/transcriptions": ["custom", "fixture-dictation-key", "fixture-transcriber"],
  "https://api.cohere.com/v2/audio/transcriptions": ["cohere", "fixture-cohere-key", "cohere-transcribe-03-2026"],
  "https://api.groq.com/openai/v1/audio/transcriptions": ["groq", "fixture-groq-key", "whisper-large-v3-turbo"],
  "https://api.openai.com/v1/audio/transcriptions": ["openai", "fixture-openai-key", "whisper-1"],
  "https://openrouter.ai/api/v1/audio/transcriptions": ["openrouter", "fixture-openrouter-key", "openai/whisper-1"],
};
globalThis.fetch = async (url, init) => {
  const address = String(url instanceof Request ? url.url : url);
  const contract = contracts[address];
  if (contract) {
    const [provider, key, model] = contract;
    const form = init.body;
    const file = form.get("file");
    if (init.redirect !== "manual" || init.headers.Authorization !== `Bearer ${key}` ||
        form.get("model") !== model || form.get("response_format") !== (provider === "cohere" ? null : "json") || file.type !== "audio/wav") {
      throw new Error("Unexpected transcription contract");
    }
    appendFileSync(process.env.PROMI_DICTATION_EVIDENCE, JSON.stringify({ provider, model: form.get("model"), language: form.get("language"), size: file.size, fields: [...form.keys()] }) + "\n");
    const mode = readFileSync(process.env.PROMI_DICTATION_RESPONSE, "utf8");
    if (mode === "failure") return new Response(`${key} private provider body`, { status: 400 });
    if (mode === "redirect") return new Response("private", { status: 307, headers: { Location: "https://elsewhere.example" } });
    return Response.json({ text: " fixture dictated text " });
  }
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/u.test(address)) return original(url, init);
  throw new Error("External network disabled in dictation fixture");
};
