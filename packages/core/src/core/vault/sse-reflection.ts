/** Core-private recognizers for ordinary native codec concatenation, not general DLP.
 * Audited against pi-ai 1.4 staged completions, Mistral, Responses and Anthropic parsers.
 * Whole wire frames are held by the caller, so neither raw provider callbacks nor parsed
 * deltas see a still-ambiguous prefix. No protocol values are rewritten.
 */
const fail = () => new Error("CREDENTIAL_HTTP_UNAVAILABLE");
const MAX_CHANNELS = 256;

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): ObjectValue => v !== null && typeof v === "object" && !Array.isArray(v) ? v as ObjectValue : {};
const index = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : "0";

class Pattern {
  readonly table: number[] = [];
  constructor(readonly needle: string) {
    let j = 0;
    for (let i = 1; i < needle.length; i++) {
      while (j && needle[i] !== needle[j]) j = this.table[j - 1]!;
      if (needle[i] === needle[j]) j++;
      this.table[i] = j;
    }
    this.table[0] = 0;
  }
}
class Matcher {
  private position = 0;
  constructor(private readonly pattern: Pattern) {}
  push(text: string) {
    const { needle, table } = this.pattern;
    for (let i = 0; i < text.length; i++) {
      const char = text[i]!;
      while (this.position && char !== needle[this.position]) this.position = table[this.position - 1]!;
      if (char === needle[this.position]) this.position++;
      if (this.position === needle.length) throw fail();
    }
  }
  get ambiguous() { return this.position > 0; }
}

/** Streaming JSON-string lexer for tool arguments: escapes can themselves cross deltas.
 * Only string values/keys are decoded; separate JSON strings are never concatenated.
 */
class Channel {
  readonly matchers: Matcher[];
  private strings: Matcher[] = [];
  private quoted = false;
  private escape = false;
  private unicode: string | undefined;
  constructor(private readonly patterns: readonly Pattern[], private readonly json: boolean) {
    this.matchers = patterns.map(p => new Matcher(p));
  }
  push(text: string) {
    for (const m of this.matchers) m.push(text);
    if (!this.json) return;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (!this.quoted) {
        if (c === '"') { this.quoted = true; this.strings = this.patterns.map(p => new Matcher(p)); }
        continue;
      }
      let decoded = c;
      if (this.unicode !== undefined) {
        if (!/[0-9a-f]/iu.test(c)) throw fail();
        this.unicode += c;
        if (this.unicode.length < 4) continue;
        decoded = String.fromCharCode(parseInt(this.unicode, 16));
        this.unicode = undefined;
      } else if (this.escape) {
        this.escape = false;
        if (c === "u") { this.unicode = ""; continue; }
        const escapes: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (!(c in escapes)) throw fail();
        decoded = escapes[c]!;
      } else if (c === "\\") { this.escape = true; continue; }
      else if (c === '"') { this.quoted = false; this.strings = []; continue; }
      for (const m of this.strings) m.push(decoded);
    }
  }
  get ambiguous() { return [...this.matchers, ...this.strings].some(m => m.ambiguous); }
}

export class NativeSseReflection {
  private readonly patterns: Pattern[];
  private readonly channels = new Map<string, Channel>();
  private completionKind = "";
  private completionBlock = 0;
  private detailKind = "";
  private detailBlock = 0;
  // Completions' ensureToolCallBlock uses two alias maps, not index ?? id.
  private readonly toolIndices = new Map<number, { key: string; index: number | undefined }>();
  private readonly toolIds = new Map<string, { key: string; index: number | undefined }>();
  private toolBlocks = 0;
  constructor(value: string, private readonly mistral = false) {
    this.patterns = [...new Set([value, encodeURIComponent(value), new URLSearchParams([["k", value]]).toString().slice(2), Buffer.from(value).toString("base64")])].filter(Boolean).map(p => new Pattern(p));
  }
  private push(key: string, value: unknown, json = false) {
    if (typeof value !== "string" || !value) return;
    let channel = this.channels.get(key);
    if (!channel) {
      if (this.channels.size >= MAX_CHANNELS) throw fail();
      channel = new Channel(this.patterns, json);
      this.channels.set(key, channel);
    }
    channel.push(value);
  }
  private completion(kind: string, text: unknown) {
    if (typeof text !== "string" || !text) return;
    if (!this.mistral) { this.push(`c:${kind}`, text); return; }
    if (this.completionKind !== kind) {
      this.channels.delete(`c:block:${this.completionBlock}`);
      this.completionBlock++;
      this.completionKind = kind;
    }
    this.push(`c:block:${this.completionBlock}`, text);
  }
  private toolKey(tool: ObjectValue): string {
    if (this.mistral) {
      // Mistral uses a typed Map key: index ?? callId, with NO index/id aliasing.
      // When index is absent, deriveMistralToolCallId("toolcall:0", 0) returns
      // "toolcall0" directly (nine normalized alphanumeric characters, no hash).
      if (tool.index !== undefined && tool.index !== null) return `m:tool:index:${String(tool.index)}`;
      const id = typeof tool.id === "string" && tool.id && tool.id !== "null" ? tool.id : "toolcall0";
      return `m:tool:id:${id}`;
    }
    const streamIndex = typeof tool.index === "number" ? tool.index : undefined;
    const id = typeof tool.id === "string" && tool.id ? tool.id : undefined;
    let block = streamIndex === undefined ? undefined : this.toolIndices.get(streamIndex);
    if (!block && id !== undefined) block = this.toolIds.get(id);
    if (!block) {
      if (this.toolBlocks >= MAX_CHANNELS) throw fail();
      block = { key: `c:tool:block:${this.toolBlocks++}`, index: streamIndex };
      if (streamIndex !== undefined) this.rememberTool(this.toolIndices, streamIndex, block);
    }
    // Match the parser's one-time index assignment, not arbitrary reindexing.
    if (streamIndex !== undefined && block.index === undefined) {
      block.index = streamIndex;
      this.rememberTool(this.toolIndices, streamIndex, block);
    }
    if (id !== undefined) this.rememberTool(this.toolIds, id, block);
    return block.key;
  }
  private rememberTool<K>(map: Map<K, { key: string; index: number | undefined }>, alias: K, block: { key: string; index: number | undefined }) {
    // Empty argument deltas and repeated ID aliases must not grow state unboundedly.
    if (!map.has(alias) && map.size >= MAX_CHANNELS) throw fail();
    map.set(alias, block);
  }
  accept(data: string) {
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { return; }
    const e = object(parsed);
    // Both maintained completion parsers consume choices[0], not all choices.
    const choice = object(Array.isArray(e.choices) ? e.choices[0] : undefined);
    const d = object(choice.delta);
    for (const field of this.mistral ? [] : ["reasoning_content", "reasoning", "reasoning_text"]) {
      if (typeof d[field] === "string" && d[field]) { this.completion("thinking", d[field]); break; }
    }
    if (typeof d.content === "string") this.completion("text", d.content);
    else if (this.mistral && Array.isArray(d.content)) for (const item of d.content) {
      if (typeof item === "string") this.completion("text", item);
      else {
        const part = object(item);
        if (part.type === "text") this.completion("text", part.text);
        if (part.type === "thinking" && Array.isArray(part.thinking)) {
          this.completion("thinking", part.thinking.map(p => object(p).text ?? "").join(""));
        }
      }
    }
    if (!this.mistral && Array.isArray(d.reasoning_details)) for (const entry of d.reasoning_details) {
      const detail = object(entry);
      if (detail.type !== "reasoning.text" && detail.type !== "reasoning.summary") {
        this.detailKind = ""; continue;
      }
      if (this.detailKind !== detail.type) {
        this.channels.delete(`c:detail:${this.detailBlock}`);
        this.detailBlock++; this.detailKind = detail.type;
      }
      this.push(`c:detail:${this.detailBlock}`, detail.type === "reasoning.text" ? detail.text : detail.summary);
    }
    if (Array.isArray(d.tool_calls)) for (const entry of d.tool_calls) {
      if (this.mistral) {
        this.channels.delete(`c:block:${this.completionBlock}`);
        this.completionKind = "";
      }
      const tool = object(entry);
      const args = object(tool.function).arguments;
      const key = this.toolKey(tool);
      if (this.mistral) this.push(key, typeof args === "string" ? args : JSON.stringify(args || {}), true);
      else if (typeof args === "string" && args) this.push(key, args, true);
      else this.push(key, object(tool.custom).input);
    }
    // Responses merges by output_index (including all text/refusal parts in one item).
    const r = `r:${index(e.output_index)}`;
    if (e.type === "response.output_item.added") {
      const item = object(e.item);
      this.channels.delete(r);
      if (item.type === "function_call") this.push(r, item.arguments, true);
      if (item.type === "custom_tool_call") this.push(r, item.input);
    }
    if (["response.output_text.delta", "response.refusal.delta", "response.reasoning_text.delta", "response.reasoning_summary_text.delta"].includes(String(e.type))) this.push(r, e.delta);
    if (e.type === "response.reasoning_summary_part.done") this.push(r, "\n\n");
    if (e.type === "response.function_call_arguments.delta") this.push(r, e.delta, true);
    if (e.type === "response.custom_tool_call_input.delta") this.push(r, e.delta);
    // done arguments/input are complete replacements, covered by the existing per-frame check.
    if (e.type === "response.output_item.done") {
      const item = object(e.item);
      let complete: unknown;
      if (item.type === "message" && Array.isArray(item.content)) complete = item.content.map(p => {
        const part = object(p); return part.type === "output_text" ? part.text : part.refusal;
      }).join("");
      if (item.type === "reasoning") {
        const parts = Array.isArray(item.summary) && item.summary.length ? item.summary : item.content;
        if (Array.isArray(parts)) complete = parts.map(p => object(p).text).join("\n\n");
      }
      this.channels.delete(r);
      this.push(r, complete);
      this.channels.delete(r);
    }
    // Anthropic keeps a separate block for each index, seeded by content_block_start.
    const a = `a:${index(e.index)}`;
    const block = object(e.content_block);
    if (e.type === "content_block_start") {
      this.channels.delete(a);
      if (block.type === "text") this.push(a, block.text);
      if (block.type === "thinking") this.push(a, block.thinking);
      if (block.type === "thinking") this.push(`${a}:signature`, block.signature);
    }
    if (e.type === "content_block_delta") {
      const delta = object(e.delta);
      if (delta.type === "text_delta") this.push(a, delta.text);
      if (delta.type === "thinking_delta") this.push(a, delta.thinking);
      if (delta.type === "input_json_delta") this.push(a, delta.partial_json, true);
      if (delta.type === "signature_delta") this.push(`${a}:signature`, delta.signature);
    }
    if (e.type === "content_block_stop") { this.channels.delete(a); this.channels.delete(`${a}:signature`); }
  }
  get ambiguous() { return [...this.channels.values()].some(c => c.ambiguous); }
}
