// Independent output semantics from pi-web-search@1.7.0 (MIT). No Coding Agent helpers.
import type { ToolExecutionResult, NativeJson } from "@promi/runtime/plugins";
import { applyCitations } from "./google.ts";
import { array, record, text, type StreamResult, type Source, type SearchResultDetail } from "./types.ts";
/** Omit optional undefined properties as JSON does, but reject non-JSON/nonfinite data.
 * This is result serialization, not validation of a stand-in for another runtime value. */
export function webJson(value: unknown): NativeJson {
  let nodes = 0; const seen = new Set<object>();
  function copy(v: unknown, depth: number): NativeJson {
    if (++nodes > 32768 || depth > 48) throw new Error("Web result structural limit");
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (!v || typeof v !== "object" || seen.has(v)) throw new Error("Invalid web result JSON"); seen.add(v);
    try {
      if (Array.isArray(v)) return v.map(x => copy(x, depth + 1));
      const out: Record<string, NativeJson> = {};
      for (const key of Object.keys(v)) { const descriptor = Object.getOwnPropertyDescriptor(v, key); if (!descriptor || !("value" in descriptor)) throw new Error("Invalid web result accessor"); if (descriptor.value !== undefined) Object.defineProperty(out, key, { value: copy(descriptor.value, depth + 1), enumerable: true }); }
      return out;
    } finally { seen.delete(v); }
  }
  const result = copy(value, 0); if (Buffer.byteLength(JSON.stringify(result), "utf8") > 2 * 1024 * 1024) throw new Error("Web result byte limit"); return result;
}
export function formatResult(value: string, details: unknown): ToolExecutionResult {
  // Pinned tool output limits: whole-line head, 2000 lines / 50 KiB, plus marker.
  const lines = value.split("\n"), kept: string[] = []; let bytes = 0;
  for (const line of lines) { const next = Buffer.byteLength(line, "utf8") + (kept.length ? 1 : 0); if (kept.length >= 2000 || bytes + next > 50 * 1024) break; kept.push(line); bytes += next; }
  const truncated = kept.length < lines.length;
  return { output: [{ type: "text", text: kept.join("\n") + (truncated ? "\n\n[Truncated]" : "") }], details: webJson(details) };
}
export function resolveCitedText(result: StreamResult) { const cited = applyCitations(result.text, result.groundingMetadata); return { text: cited.text, sources: result.sources?.length ? result.sources : cited.sources }; }
export interface FailedUrl { url?: string; status?: string }
export function extractUrlContextStatus(result: StreamResult) {
  const meta = record(result.urlContextMetadata), rows = array(meta.urlMetadata || meta.url_metadata), retrieved: string[] = [], failed: FailedUrl[] = [];
  for (const value of rows) { const m = record(value), status = text(m.urlRetrievalStatus || m.url_retrieval_status), url = text(m.retrievedUrl || m.retrieved_url || m.url);
    if (status === "URL_RETRIEVAL_STATUS_SUCCESS") { if (url) retrieved.push(url); } else failed.push({ url, status });
  }
  return { retrieved, failed };
}
export function collectAdditionalSearchResults(result: StreamResult, sources: Source[], options: { dedupe?: boolean } = {}) {
  const seen = new Set<string>(), out: SearchResultDetail[] = [];
  for (const item of result.searchResults || []) { if (!item.url || sources.some(s => s.url === item.url)) continue; const key = `${item.title || ""}\t${item.url}`; if (options.dedupe && seen.has(key)) continue; seen.add(key); out.push(item); } return out;
}
function urlStatus(summary: string, retrieved: string[], failed: FailedUrl[]) { return failed.length ? summary + `\n\n## URL Status\n✅ Retrieved: ${retrieved.length}\n❌ Failed: ${failed.length}` + failed.map(f => `\n- ${f.url}: ${f.status}`).join("") : summary; }
function sourcesSection(summary: string, sources: Source[]) { return sources.length && !summary.includes("## Sources") ? summary + `\n\n## Sources\n${sources.map((s, i) => `${i + 1}. [${s.title}](${s.url})`).join("\n")}` : summary; }
function additionalSection(summary: string, results: SearchResultDetail[], options: { limit?: number; includeMeta?: boolean } = {}) {
  if (!results.length) return summary; const visible = options.limit === undefined ? results : results.slice(0, options.limit);
  const lines = visible.map((r, i) => { const label = r.title || r.url || `Result ${i + 1}`, url = r.url ? ` - ${r.url}` : "", meta = options.includeMeta ? [r.source, r.type, r.status, r.query ? `query=${r.query}` : undefined].filter(Boolean).join(", ") : ""; return `${i + 1}. ${label}${url}${meta ? ` (${meta})` : ""}`; });
  return summary + `\n\n## Additional Search Results\n${lines.join("\n")}` + (results.length > visible.length ? `\n... and ${results.length - visible.length} more results in tool details.` : "");
}
function resultDetails(result: StreamResult, sources: Source[], retrieved: string[] | undefined, failed: FailedUrl[], model: string) {
  return { sources, providerKind: result.providerKind, nativeSearchUsed: result.nativeSearchUsed, nativeSearchEvents: result.nativeSearchEvents, nativeSearchCalls: result.nativeSearchCalls,
    searchQueries: result.searchQueries || record(result.groundingMetadata).webSearchQueries, searchResults: result.searchResults, citations: result.citations,
    retrieved, failed: failed.length ? failed : undefined, model, grounded: sources.length > 0 || (result.searchResults?.length || 0) > 0, resultCount: result.searchResults?.length || sources.length };
}
export function formatWebSearchResult(result: StreamResult, options: { modelId: string }) {
  const cited = resolveCitedText(result), extra = collectAdditionalSearchResults(result, cited.sources, { dedupe: true }), status = extractUrlContextStatus(result);
  return formatResult(additionalSection(sourcesSection(urlStatus(cited.text, status.retrieved, status.failed), cited.sources), extra), resultDetails(result, cited.sources, status.retrieved.length ? status.retrieved : undefined, status.failed, options.modelId));
}
export function formatUrlContextResult(result: StreamResult, options: { modelId: string }) {
  const cited = resolveCitedText(result), extra = collectAdditionalSearchResults(result, cited.sources), status = extractUrlContextStatus(result);
  let summary = urlStatus(cited.text, status.retrieved, status.failed);
  if (!status.retrieved.length && !status.failed.length && !cited.sources.length && !extra.length) summary += `\n\n## URL Context Verification\n⚠️ No verified URL context metadata was returned by provider ${result.providerKind || "unknown"}. Treat the answer as ungrounded unless sources, retrieved URLs, or searchResults are present in tool details.`;
  return formatResult(additionalSection(sourcesSection(summary, cited.sources), extra, { limit: 8, includeMeta: true }), resultDetails(result, cited.sources, status.retrieved, status.failed, options.modelId));
}
