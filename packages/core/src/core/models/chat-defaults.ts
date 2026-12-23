/** Default capabilities for user-defined and plugin-defined chat models. */
export function chatModelDefaults() {
  return { reasoning: false, input: ["text"], contextWindow: 128_000, maxTokens: 16_384,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}
