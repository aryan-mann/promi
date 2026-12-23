// Substitute only external HTTP. Vault, SDK, Core, source identity and client remain genuine.
import { appendFileSync, readFileSync, watch } from "node:fs";
const original = globalThis.fetch;
const contracts = [
  { id: "cohere", endpoint: "https://api.cohere.com/v2/audio/transcriptions", model: "cohere-transcribe-03-2026" },
  { id: "deepgram", endpoint: "https://api.deepgram.com/v1/listen", model: "nova-3" },
  { id: "groq", endpoint: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-large-v3-turbo" },
  { id: "openai", endpoint: "https://api.openai.com/v1/audio/transcriptions", model: "whisper-1" },
  { id: "openrouter", endpoint: "https://openrouter.ai/api/v1/audio/transcriptions", model: "openai/whisper-1" },
  { id: "generic", endpoint: "https://vault-fixture.example/v1/lookup" },
];
const tokens = ["scratch-vault-original-token", "scratch-vault-replacement-token", "scratch-vault-recreated-token", "scratch/vault-escaped-token"];
async function heldResponse(path) {
  await new Promise((resolve, reject) => {
    const watcher = watch(path, check);
    const timer = setTimeout(() => { watcher.close(); reject(new Error("Fixture response was not released")); }, 15_000);
    function check() {
      if (readFileSync(path, "utf8") === "hold") return;
      clearTimeout(timer); watcher.close(); resolve();
    }
    check();
  });
}
globalThis.fetch = async (url, init) => {
  const address = String(url instanceof Request ? url.url : url);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/u.test(address)) return original(url, init);
  const record = data => appendFileSync(process.env.PROMI_VAULT_EVIDENCE, JSON.stringify(data) + "\n");
  const parsed = new URL(address);
  const contract = contracts.find(candidate => candidate.endpoint === parsed.origin + parsed.pathname);
  if (!contract) { record({ unexpectedExternalRequest: true }); throw new Error("External network disabled in vault fixture"); }
  const headers = new Headers(init?.headers);
  const tokenIndex = tokens.findIndex(token => contract.id === "generic" ? headers.get("X-API-Key") === token
    : headers.get("Authorization") === `${contract.id === "deepgram" ? "Token" : "Bearer"} ${token}`);
  let valid = tokenIndex >= 0 && init.method === "POST" && init.redirect === "manual";
  if (contract.id === "generic") {
    valid = valid && !headers.has("Authorization") && headers.get("Content-Type") === "application/json"
      && init.body === '{"operation":"lookup"}' && !parsed.search;
  } else if (contract.id === "deepgram") {
    valid = valid && init.body instanceof Blob && init.body.size === 64044 && headers.get("Content-Type") === "audio/wav"
      && parsed.searchParams.get("model") === contract.model && parsed.searchParams.get("language") === "en" && [...parsed.searchParams.keys()].length === 2;
  } else {
    const form = init.body;
    const file = form instanceof FormData ? form.get("file") : undefined;
    const expected = contract.id === "cohere" ? "file,language,model" : "file,language,model,response_format";
    valid = valid && form instanceof FormData && form.get("model") === contract.model && form.get("language") === "en"
      && file instanceof Blob && file.type === "audio/wav" && file.size === 64044 && !parsed.search
      && [...form.keys()].sort().join(",") === expected && (contract.id === "cohere" || form.get("response_format") === "json");
  }
  const modePath = process.env.PROMI_VAULT_RESPONSE_MODE;
  const mode = readFileSync(modePath, "utf8");
  let encodedBody;
  if (mode === "slash" || mode === "unicode") {
    const token = tokens[tokenIndex] ?? "";
    const escaped = mode === "slash" ? token.replaceAll("/", "\\/")
      : [...token].map(character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    encodedBody = `{"text":"${escaped}"}`;
    valid = valid && !!token && JSON.parse(encodedBody).text === token && !encodedBody.includes(token);
  }
  record({ valid, credentialGeneration: tokenIndex + 1, provider: contract.id }); // No auth, key, URL query or payload persistence.
  if (!valid) throw new Error("Unexpected private HTTP contract");
  if (mode === "hold") await heldResponse(modePath);
  if (encodedBody !== undefined) return new Response(encodedBody, { headers: { "Content-Type": "application/json" } });
  if (contract.id === "generic") return Response.json({ answer: "generic vault result" });
  if (contract.id === "deepgram") return Response.json({ results: { channels: [{ alternatives: [{ transcript: " scratch vault transcription " }] }] } });
  return Response.json({ text: " scratch vault transcription " });
};
