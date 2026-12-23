// Independent citation/result algorithms from pi-web-search@1.7.0 (MIT, ttttmr).
import type { SearchResultDetail, Source } from "./types.ts";
export function pushUniqueSource(sources: Source[], source: Source): number {
  const url = source.url || "", title = source.title || "Unknown";
  const i = sources.findIndex(s => s.url === url && s.title === title); if (i >= 0) return i;
  sources.push({ title, url }); return sources.length - 1;
}
export function pushUniqueString(values: string[], value: string | undefined | null) { if (value && !values.includes(value)) values.push(value); }
export function pushUniqueSearchResult(results: SearchResultDetail[], result: SearchResultDetail) {
  const key = (r: SearchResultDetail) => `${r.url || ""}\t${r.title || ""}\t${r.query || ""}\t${r.citedText || ""}\t${r.type || ""}`;
  if (!results.some(r => key(r) === key(result))) results.push(result);
}
export function pushNativeSearchEvent(events: string[], event: string) { if (!events.includes(event)) events.push(event); }
export function normalizeSearchUrl(url: string): string {
  try { const parsed = new URL(url); parsed.hash = "";
    if (!/(^|\.)youtube\.com$/i.test(parsed.hostname) && !/(^|\.)youtu\.be$/i.test(parsed.hostname)) {
      for (const name of ["ref", "referral_type", "openLinerExtension", "_clear", "lang", "api-mode"]) parsed.searchParams.delete(name);
      for (const name of [...parsed.searchParams.keys()]) if (name.toLowerCase().startsWith("utm_")) parsed.searchParams.delete(name);
    }
    const query = parsed.searchParams.toString(); parsed.search = query ? `?${query}` : ""; return parsed.toString();
  } catch { return url; }
}
export function titleFromUrl(url: string): string { try { const p = new URL(url); return p.pathname.split("/").filter(Boolean).pop() || p.hostname || url; } catch { return url; } }
export function mergeSearchResultMetadata(results: SearchResultDetail[], extras: SearchResultDetail[]) {
  for (const extra of extras) { if (!extra.url) continue; const r = results.find(x => x.url === extra.url); if (!r) continue;
    if (!r.title && extra.title) r.title = extra.title; if (!r.query && extra.query) r.query = extra.query;
    if (!r.citedText && extra.citedText) r.citedText = extra.citedText; if (!r.status && extra.status) r.status = extra.status;
    if (!r.type && extra.type) r.type = extra.type; if (!r.source && extra.source) r.source = extra.source;
  }
}
export function isLikelyJunkSearchUrl(url: string | undefined): boolean {
  if (!url) return true;
  try { const path = decodeURIComponent(new URL(url).pathname).toLowerCase();
    return [".gz", ".zip", ".tgz", ".tar", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".webm", ".mp4", ".mp3", ".wav", ".eps", ".sql", ".csv", ".xls", ".xlsx", ".ppt", ".pptx"].some(s => path.endsWith(s)) || path === "/%" || path.endsWith("/%");
  } catch { return false; }
}
export function sanitizeSearchResults(results: SearchResultDetail[]): SearchResultDetail[] {
  const out: SearchResultDetail[] = [];
  for (const result of results) { const next = { ...result, url: result.url ? normalizeSearchUrl(result.url) : result.url }; if (next.url && isLikelyJunkSearchUrl(next.url)) continue; pushUniqueSearchResult(out, next); } return out;
}
export function deriveSources(results: SearchResultDetail[], citations: SearchResultDetail[] = []): Source[] {
  const out: Source[] = []; for (const item of [...citations, ...results]) { if (!item.url) continue; const url = normalizeSearchUrl(item.url); if (!isLikelyJunkSearchUrl(url)) pushUniqueSource(out, { title: item.title || titleFromUrl(url), url }); } return out;
}
export function normalizeCitedSources(sources: Source[]): Source[] { return sources.map(s => ({ ...s, url: normalizeSearchUrl(s.url) })).filter(s => !isLikelyJunkSearchUrl(s.url)); }
export type IndexCitation = { endIndex?: number; title: string; url: string };
export type TextCitation = { citedText?: string; title: string; url: string };
export function preserveInlineCitations(text: string, citations: IndexCitation[]) { const sources: Source[] = []; for (const c of citations) if (c.url) pushUniqueSource(sources, c); return { text, sources }; }
export function applyIndexCitations(text: string, citations: IndexCitation[]) {
  const sources: Source[] = [];
  const insertions = citations.filter(c => c.url && c.endIndex !== undefined).map(c => ({ index: Math.max(0, Math.min(c.endIndex!, text.length)), marker: `[${pushUniqueSource(sources, c) + 1}]` })).sort((a, b) => b.index - a.index);
  let result = text; const seen = new Set<string>();
  for (const i of insertions) { const key = `${i.index}:${i.marker}`; if (seen.has(key)) continue; seen.add(key); result = result.slice(0, i.index) + i.marker + result.slice(i.index); }
  for (const c of citations) if (c.url) pushUniqueSource(sources, c); return { text: result, sources };
}
export function applyTextCitations(text: string, citations: TextCitation[]) {
  const sources: Source[] = [], insertions: Array<{ index: number; marker: string }> = [], used = new Set<string>();
  for (const c of citations) { if (!c.url) continue; const marker = `[${pushUniqueSource(sources, c) + 1}]`, cited = c.citedText?.trim(); if (!cited) continue;
    const start = text.indexOf(cited); if (start < 0) continue; const end = start + cited.length, key = `${end}:${marker}`; if (used.has(key)) continue; used.add(key); insertions.push({ index: end, marker });
  }
  let result = text; for (const i of insertions.sort((a, b) => b.index - a.index)) result = result.slice(0, i.index) + i.marker + result.slice(i.index); return { text: result, sources };
}
