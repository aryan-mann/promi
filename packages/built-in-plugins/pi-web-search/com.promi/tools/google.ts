// Independent grounding/citation logic ported from pi-web-search@1.7.0 (MIT).
import { array, record, text, strings, type SearchResultDetail, type Source } from "./types.ts";
import { pushUniqueSearchResult, titleFromUrl } from "./results.ts";
export function extractGoogleSearchDetails(metadata: unknown) {
  const m = record(metadata), chunks = array(m.groundingChunks), supports = array(m.groundingSupports);
  const searchQueries = strings(m.webSearchQueries), searchResults: SearchResultDetail[] = [], citations: SearchResultDetail[] = [];
  chunks.forEach((chunk, index) => { const web = record(record(chunk).web); if (!Object.keys(web).length) return;
    pushUniqueSearchResult(searchResults, { title: text(web.title) || "Unknown", url: text(web.uri) || "", source: "google.groundingChunks", type: "web", raw: { index, ...web } });
  });
  supports.forEach(support => { const s = record(support); for (const index of array(s.groundingChunkIndices)) {
    if (typeof index !== "number") continue; const web = record(record(chunks[index]).web); if (!Object.keys(web).length) continue;
    pushUniqueSearchResult(citations, { title: text(web.title) || "Unknown", url: text(web.uri) || "", citedText: text(record(s.segment).text), source: "google.groundingSupports", type: "citation", raw: support });
  } });
  return { searchQueries, searchResults, citations };
}
export async function resolveGoogleGroundingRedirectUrls(results: SearchResultDetail[], citations: SearchResultDetail[], signal: AbortSignal | undefined, assertCurrent: () => void) {
  const isRedirect = (s: string | undefined): s is string => {
    if (!s || !s.startsWith("https://vertexaisearch.cloud.google.com/grounding-api-redirect/")) return false;
    const url = new URL(s); return url.hostname === "vertexaisearch.cloud.google.com" && !url.username && !url.password;
  };
  const urls = [...new Set([...results, ...citations].map(i => i.url).filter(isRedirect))], resolved = new Map<string, string>();
  await Promise.all(urls.slice(0, 20).map(async url => {
    assertCurrent(); signal?.throwIfAborted();
    try { const response = await fetch(url, { method: "HEAD", redirect: "manual", signal, credentials: "omit" });
      assertCurrent(); const location = response.headers.get("location"); if (location) resolved.set(url, location); void response.body?.cancel().catch(() => {});
    } catch { assertCurrent(); signal?.throwIfAborted(); }
  }));
  for (const item of [...results, ...citations]) { const url = item.url && resolved.get(item.url); if (!url) continue; item.url = url; if (!item.title || item.title === "Unknown") item.title = titleFromUrl(url); }
}
export function applyCitations(value: string, metadata: unknown): { text: string; sources: Source[] } {
  const m = record(metadata), chunks = array(m.groundingChunks), supports = array(m.groundingSupports);
  const sources = chunks.filter(c => Object.keys(record(record(c).web)).length).map(c => { const web = record(record(c).web); return { title: text(web.title) || "Unknown", url: text(web.uri) || "" }; });
  if (!supports.length || !sources.length) return { text: value, sources };
  const insertions = supports.flatMap(s => { const row = record(s), end = record(row.segment).endIndex, indices = array(row.groundingChunkIndices);
    return typeof end === "number" && indices.length ? [{ index: end, marker: indices.map(i => `[${Number(i) + 1}]`).join("") }] : [];
  }).sort((a, b) => b.index - a.index);
  const encoder = new TextEncoder(), decoder = new TextDecoder(), bytes = encoder.encode(value), parts: Uint8Array[] = []; let last = bytes.length;
  for (const insertion of insertions) { const pos = Math.min(insertion.index, last); if (pos < last) parts.unshift(bytes.subarray(pos, last)); parts.unshift(encoder.encode(insertion.marker)); last = pos; }
  if (last > 0) parts.unshift(bytes.subarray(0, last));
  const result = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0)); let offset = 0; for (const p of parts) { result.set(p, offset); offset += p.length; }
  return { text: decoder.decode(result), sources };
}
