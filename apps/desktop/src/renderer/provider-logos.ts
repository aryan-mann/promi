/** Local artwork only. A provider's label must never become a URL or file path. */
const aliases = {
  bedrock: ["amazon bedrock", "aws bedrock", "bedrock"],
  ling: ["ant ling", "antling"],
  anthropic: ["anthropic", "claude"],
  azure: ["azure openai", "azure"],
  baseten: ["baseten"],
  cerebras: ["cerebras"],
  cloudflare: ["cloudflare ai gateway", "cloudflare workers ai", "cloudflare"],
  deepseek: ["deepseek", "deep seek"],
  fireworks: ["fireworks", "fireworksai"],
  githubcopilot: ["github copilot", "githubcopilot"],
  google: ["google", "gemini"],
  vertexai: ["google vertex ai", "google vertex", "vertex ai", "vertexai"],
  groq: ["groq"],
  huggingface: ["huggingface", "hugging face"],
  kimi: ["kimi coding", "kimi"],
  meta: ["meta"],
  minimax: ["minimax", "mini max"],
  mistral: ["mistral", "mistralai"],
  moonshot: ["moonshotai", "moonshot ai", "moonshot"],
  nvidia: ["nvidia"],
  openai: ["openai", "open ai", "chatgpt"],
  codex: ["openai codex", "codex"],
  opencode: ["opencode", "open code"],
  openrouter: ["openrouter", "open router"],
  qwen: ["qwen", "qwen token plan"],
  pi: ["radius", "pi radius"],
  together: ["together", "togetherai"],
  typesafeai: ["typesafe", "typesafe ai"],
  vercel: ["vercel ai gateway", "vercel"],
  xai: ["xai", "x ai", "grok"],
  xiaomi: ["xiaomi", "xiaomimimo", "mimo"],
  zai: ["zai", "z ai", "zhipu"],
} as const;

type Logo = keyof typeof aliases;
const exact = new Map<string, Logo>();
for (const logo of Object.keys(aliases) as Logo[]) {
  for (const alias of aliases[logo]) exact.set(alias, logo);
}
// Prefer specific phrases such as "Google Vertex" over the parent brand.
const phrases = [...exact].sort(([a], [b]) => b.length - a.length);

function normalize(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function providerLogo(provider: { id: string; name: string }): Logo | undefined {
  for (const value of [provider.id, provider.name]) {
    const key = normalize(value);
    const match = exact.get(key);
    if (match) return match;
    const words = " " + key + " ";
    const phrase = phrases.find(([alias]) => words.includes(" " + alias + " "));
    if (phrase) return phrase[1];
  }
  return undefined;
}
