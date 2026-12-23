// Raw event observation uses the PUBLIC SDK StreamOptions.onProviderStreamEvent.
// It does not extract execute callbacks, wrap transports, or replay an assistant.
import { array, record, strings, text, type NativeSearchCallDetail, type ProviderKind, type SearchResultDetail, type StreamResult, type Source } from "./types.ts";
import { applyIndexCitations, applyTextCitations, deriveSources, mergeSearchResultMetadata, normalizeCitedSources, preserveInlineCitations, pushNativeSearchEvent, pushUniqueSearchResult, pushUniqueString, sanitizeSearchResults, titleFromUrl, type IndexCitation, type TextCitation } from "./results.ts";
import { extractGoogleSearchDetails, resolveGoogleGroundingRedirectUrls } from "./google.ts";
import { webJson } from "./format.ts";
export class NativeWebObservation {
  accumulatedText = ""; groundingMetadata?: unknown; urlContextMetadata?: unknown;
  readonly nativeSearchEvents: string[] = []; readonly nativeSearchCalls: NativeSearchCallDetail[] = [];
  readonly searchQueries: string[] = []; readonly searchResults: SearchResultDetail[] = [];
  readonly indexCitations: IndexCitation[] = []; readonly textCitations: TextCitation[] = [];
  private ollama?: StreamResult; private count = 0;
  constructor(readonly kind: ProviderKind, readonly grok: boolean) {}
  observe(value: unknown) {
    if (++this.count > 32768) throw new Error("Web event limit");
    // Snapshot actual protocol DATA while its native callback fence is live.
    // No nominal SDK models/definitions or private ownership proof is cloned.
    const event = record(webJson(value)), type = text(event.type) || "";
    if (event.error || type === "error" || type === "response.failed") throw new Error("Web provider failed");
    if (this.kind === "google") { const chunk = record(event.response || event), candidate = record(array(chunk.candidates)[0]);
      for (const part of array(record(candidate.content).parts)) this.accumulatedText += text(record(part).text) || "";
      if (candidate.groundingMetadata) this.groundingMetadata = candidate.groundingMetadata;
      if (candidate.urlContextMetadata || candidate.url_context_metadata) this.urlContextMetadata = candidate.urlContextMetadata || candidate.url_context_metadata;
    } else if (this.kind === "openai" || this.kind === "xai") this.openai(event, type);
    else if (this.kind === "anthropic" || this.kind === "deepseek") this.anthropic(event, type);
    else if (this.kind === "ollama" && type === "ollama.web.result") this.ollamaResult(event);
    if (this.accumulatedText.length > 2 * 1024 * 1024 || this.searchResults.length > 4096 || this.indexCitations.length + this.textCitations.length > 4096) throw new Error("Web response limit");
  }
  private annotation(value: unknown) {
    const a = record(value); if (a.type !== "url_citation") return; const nested = record(a.url_citation || a.urlCitation), url = text(a.url || nested.url); if (!url) return;
    const end = a.end_index ?? a.endIndex ?? nested.end_index ?? nested.endIndex;
    this.indexCitations.push({ endIndex: typeof end === "number" ? end : undefined, title: text(a.title || nested.title) || titleFromUrl(url), url });
  }
  private webCall(value: unknown) {
    const item = record(value); if (item.type !== "web_search_call") return; const action = record(item.action);
    const call: NativeSearchCallDetail = { id: text(item.id), provider: this.kind, status: text(item.status), actionType: text(action.type), raw: value };
    if (Array.isArray(action.queries)) call.queries = strings(action.queries); else if (typeof action.query === "string") call.queries = [action.query];
    for (const q of call.queries || []) pushUniqueString(this.searchQueries, q);
    if (Array.isArray(action.sources)) { call.urls = action.sources.flatMap(s => typeof record(s).url === "string" ? [String(record(s).url)] : []);
      for (const raw of action.sources) { const source = record(raw), url = text(source.url); if (!url) continue;
        pushUniqueSearchResult(this.searchResults, { title: text(source.title || source.display_name || source.name) || titleFromUrl(url), url, source: `${this.kind}.web_search_call.action.sources`, type: text(source.type) || "url", raw });
      }
    }
    if (typeof action.url === "string") { call.urls = [...(call.urls || []), action.url]; pushUniqueSearchResult(this.searchResults, { title: titleFromUrl(action.url), url: action.url, source: `${this.kind}.web_search_call.action.${action.type}`, type: text(action.type), raw: action }); }
    const prior = call.id && this.nativeSearchCalls.find(c => c.id === call.id);
    if (prior) { for (const key of Object.keys(call) as (keyof NativeSearchCallDetail)[]) if (call[key] !== undefined) Object.assign(prior, { [key]: call[key] }); } else this.nativeSearchCalls.push(call);
  }
  private response(value: unknown) { for (const raw of array(record(value).output)) { this.webCall(raw); const item = record(raw); if (item.type !== "message") continue;
    for (const part of array(item.content)) if (record(part).type === "output_text") for (const annotation of array(record(part).annotations)) this.annotation(annotation);
  } }
  private openai(event: Record<string, unknown>, type: string) {
    if (type === "response.output_text.delta") this.accumulatedText += text(event.delta) || "";
    else if (type === "response.output_text.annotation.added") this.annotation(event.annotation);
    else if (type === "response.output_item.added" || type === "response.output_item.done") this.webCall(event.item);
    else if (["response.incomplete", "response.completed", "response.done"].includes(type) || record(event.response).status === "incomplete") this.response(event.response);
    else if (["response.web_search_call.in_progress", "response.web_search_call.searching", "response.web_search_call.completed"].includes(type)) {
      pushNativeSearchEvent(this.nativeSearchEvents, type); const id = text(event.item_id), status = type.replace("response.web_search_call.", ""), prior = this.nativeSearchCalls.find(c => c.id === id);
      if (prior) prior.status = status; else this.nativeSearchCalls.push({ id, provider: this.kind, status, raw: event });
    }
  }
  private anthropic(event: Record<string, unknown>, type: string) {
    if (type === "content_block_start") { const b = record(event.content_block);
      if (b.type === "text") this.accumulatedText += text(b.text) || "";
      else if (b.type === "server_tool_use" && b.name === "web_search") {
        pushNativeSearchEvent(this.nativeSearchEvents, `${this.kind}.content_block_start.server_tool_use.web_search`);
        this.nativeSearchCalls.push({ id: text(b.id), provider: this.kind, status: "in_progress", actionType: "web_search", queries: typeof record(b.input).query === "string" ? [String(record(b.input).query)] : undefined, raw: b });
      } else if (b.type === "web_search_tool_result") {
        pushNativeSearchEvent(this.nativeSearchEvents, `${this.kind}.content_block_start.web_search_tool_result`);
        const prior = this.nativeSearchCalls.find(c => c.id === b.tool_use_id); if (prior) prior.status = "completed";
        else this.nativeSearchCalls.push({ id: text(b.tool_use_id), provider: this.kind, status: "completed", actionType: "web_search", raw: b });
        if (Array.isArray(b.content)) for (const raw of b.content) { const result = record(raw), url = text(result.url); if (!url) continue; const title = text(result.title) || titleFromUrl(url);
          this.textCitations.push({ title, url }); pushUniqueSearchResult(this.searchResults, { title, url, pageAge: result.page_age === null || result.pageAge === null ? null : text(result.page_age ?? result.pageAge), source: `${this.kind}.web_search_tool_result`, type: text(result.type) || "web_search_result", raw: { toolUseId: b.tool_use_id, ...result } });
        } else if (record(b.content).type === "web_search_tool_result_error") {
          if (this.kind === "deepseek") throw new Error("DeepSeek web search failed");
          pushUniqueSearchResult(this.searchResults, { status: text(record(b.content).error_code), source: `${this.kind}.web_search_tool_result_error`, type: "web_search_tool_result_error", raw: b });
        }
      }
    } else if (type === "content_block_delta") { const delta = record(event.delta);
      if (delta.type === "text_delta") this.accumulatedText += text(delta.text) || "";
      else if (delta.type === "citations_delta") { const c = record(delta.citation), url = text(c.url); if (c.type !== "web_search_result_location" || !url) return;
        const detail = { citedText: text(c.cited_text), title: text(c.title) || titleFromUrl(url), url, source: `${this.kind}.citations_delta`, type: String(c.type), raw: c };
        this.textCitations.push({ citedText: detail.citedText, title: detail.title, url }); pushUniqueSearchResult(this.searchResults, detail);
      }
    }
  }
  private ollamaResult(event: Record<string, unknown>) {
    const query = text(event.query) || "", mode = event.mode, data = record(event.search), pages = array(event.pages).map(record), sources: Source[] = [], searchResults: SearchResultDetail[] = [];
    const limit = (v: unknown) => { const s = text(v) || ""; return s.length > 8000 ? s.slice(0, 8000) + "…" : s; };
    const lines = [mode === "url_context" ? `URL contents for: ${query}` : `Search results for "${query}" via Ollama:`];
    if (mode !== "url_context") { const hits = array(data.results).map(record).filter(r => typeof r.url === "string"); if (!hits.length) lines.push("No results found.");
      hits.forEach((hit, i) => { const url = String(hit.url), title = text(hit.title) || titleFromUrl(url), content = text(hit.content);
        searchResults.push({ title, url, citedText: content, source: "ollama.web_search", type: "search_result", query, raw: hit }); sources.push({ title, url });
        lines.push(`\n${i + 1}. ${hit.title || url}\n   ${url}${content ? `\n   ${content}` : ""}`);
      });
    }
    for (const page of pages) { const url = text(page.url) || "", title = text(page.title);
      if (!page.ok) { if (mode === "url_context") lines.push(`\n## Failed: ${url}\n${text(page.status) || "Ollama fetch failed"}`); continue; }
      lines.push(`\n## ${mode === "url_context" ? "" : "Fetched: "}${title || url}\n${url}\n\n${limit(page.content)}`);
      if (mode === "url_context" || !sources.some(s => s.url === url)) sources.push({ title: title || titleFromUrl(url), url });
      if (mode === "url_context") searchResults.push({ title, url, citedText: limit(page.content), source: "ollama.web_fetch", type: "fetched_page", raw: page });
    }
    this.ollama = { text: lines.join("\n"), sources, providerKind: "ollama", nativeSearchUsed: mode !== "url_context", ...(mode !== "url_context" ? { searchQueries: [query] } : {}), searchResults,
      ...(pages.length ? { urlContextMetadata: { urlMetadata: pages.map(p => ({ retrievedUrl: p.url, urlRetrievalStatus: p.ok ? "URL_RETRIEVAL_STATUS_SUCCESS" : "URL_RETRIEVAL_STATUS_ERROR" })) } } : {}) };
  }
  async result(signal: AbortSignal | undefined, assertCurrent: () => void): Promise<StreamResult> {
    assertCurrent(); signal?.throwIfAborted();
    if (this.kind === "ollama") { if (!this.ollama) throw new Error("Missing Ollama result event"); return this.ollama; }
    if (this.kind === "google") {
      const details = extractGoogleSearchDetails(this.groundingMetadata); await resolveGoogleGroundingRedirectUrls(details.searchResults, details.citations, signal, assertCurrent);
      const searchResults = sanitizeSearchResults(details.searchResults), citations = sanitizeSearchResults(details.citations); assertCurrent();
      return { text: this.accumulatedText || "No answer available.", sources: deriveSources(searchResults, citations), providerKind: "google", nativeSearchUsed: details.searchQueries.length > 0 || searchResults.length > 0,
        nativeSearchEvents: details.searchQueries.length ? ["google.groundingMetadata.webSearchQueries"] : [], searchQueries: details.searchQueries, searchResults, citations, groundingMetadata: this.groundingMetadata, urlContextMetadata: this.urlContextMetadata };
    }
    const openai = this.kind === "openai" || this.kind === "xai";
    const cited = openai ? (this.grok ? preserveInlineCitations : applyIndexCitations)(this.accumulatedText || "No answer available.", this.indexCitations) : applyTextCitations(this.accumulatedText || "No answer available.", this.textCitations);
    const citationDetails: SearchResultDetail[] = openai ? this.indexCitations.map(c => ({ title: c.title, url: c.url, source: `${this.kind}.url_citation`, type: "citation", raw: c })) : this.textCitations.map(c => ({ title: c.title || titleFromUrl(c.url), url: c.url, citedText: c.citedText, source: `${this.kind}.citation`, type: "citation", raw: c }));
    if (openai) for (const c of citationDetails) pushUniqueSearchResult(this.searchResults, c);
    mergeSearchResultMetadata(this.searchResults, citationDetails); const searchResults = sanitizeSearchResults(this.searchResults), citations = sanitizeSearchResults(citationDetails); mergeSearchResultMetadata(searchResults, citations);
    return { text: cited.text, sources: cited.sources.length ? normalizeCitedSources(cited.sources) : deriveSources(searchResults, citations), providerKind: this.kind,
      nativeSearchUsed: !!(this.nativeSearchEvents.length || this.nativeSearchCalls.length || searchResults.length), nativeSearchEvents: this.nativeSearchEvents, nativeSearchCalls: this.nativeSearchCalls,
      searchQueries: openai ? this.searchQueries : this.nativeSearchCalls.flatMap(c => c.queries || []), searchResults, citations };
  }
}
