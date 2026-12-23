/**
 * Streaming assistant markdown → sentences to speak. Voice mode feeds the growing text of each
 * assistant message and gets back whole sentences as soon as they are complete, so speech can start
 * while the reply streams. What doesn't read aloud (code, tables, formulas, forms, links and
 * paths) becomes a short phrase such as "I've put the code on screen."
 */

export const SPOKEN = {
  code: "I've put the code on screen.",
  diagram: "I've put a diagram on screen.",
  table: "I've put a table on screen.",
  formula: "I've put the formula on screen.",
  view: "I've put it on screen.",
  image: "I've put an image on screen.",
  link: "the link on screen",
  path: "the path on screen",
  inlineCode: "the code on screen",
} as const;

/** A first sentence longer than this is split at a clause, so the first audio comes sooner. */
const FIRST_CHUNK_CHARS = 80;
/** Longer sentences are split at clauses, then at spaces, to keep each request short. */
const MAX_CHUNK_CHARS = 240;
/** A partial line shorter than this might still turn out to be a fence, table or form. */
const CLASSIFY_CHARS = 4;

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/u;
const MATH_FENCE = /^ {0,3}\$\$/u;
const XML_BLOCK = /^ {0,3}<(promi:[a-z]+)\b/u;
const TABLE_ROW = /^ {0,3}\|/u;
const HEADING = /^ {0,3}#{1,6}(?:\s+|$)/u;
const RULE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/u;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/u;
const QUOTE = /^\s*(?:>\s?)+/u;

interface Line { readonly text: string; readonly end: number; readonly terminated: boolean }

function lineAt(text: string, position: number): Line {
  const newline = text.indexOf("\n", position);
  return newline < 0
    ? { text: text.slice(position), end: text.length, terminated: false }
    : { text: text.slice(position, newline), end: newline + 1, terminated: true };
}

/** Too little of a partial line has arrived to tell whether it starts a block. */
function undecided(line: string): boolean {
  const start = line.trimStart();
  return start.length < CLASSIFY_CHARS || (start.startsWith("<") && start.length < "<promi:x".length);
}

function startsBlock(line: string): boolean {
  return FENCE.test(line) || MATH_FENCE.test(line) || XML_BLOCK.test(line) || TABLE_ROW.test(line)
    || HEADING.test(line) || RULE.test(line.trim()) || LIST_ITEM.test(line) || QUOTE.test(line);
}

type Block =
  | { readonly kind: "skip"; readonly end: number }
  | { readonly kind: "phrase"; readonly phrase: string; readonly end: number }
  | { readonly kind: "prose"; readonly text: string; readonly end: number; readonly complete: boolean };

/** Find the line that closes a fenced block opened at `from`, if it has arrived. */
function closingLine(text: string, from: number, closes: (line: string) => boolean): number | undefined {
  let position = from;
  while (position < text.length) {
    const line = lineAt(text, position);
    if (!line.terminated) return closes(line.text) ? line.end : undefined;
    if (closes(line.text)) return line.end;
    position = line.end;
  }
  return undefined;
}

/** The block starting at `position`, or undefined while more text is needed to know. */
function readBlock(text: string, position: number, final: boolean): Block | undefined {
  const first = lineAt(text, position);
  const partial = !first.terminated && !final;
  if (first.text.trim() === "") return partial ? undefined : { kind: "skip", end: first.end };
  if (partial && undecided(first.text)) return undefined;

  const fence = FENCE.exec(first.text);
  if (fence) {
    const marker = fence[1] ?? "```";
    const closes = (line: string) => line.trim().startsWith(marker) && line.trim().replace(marker[0] === "`" ? /`/gu : /~/gu, "") === "";
    const end = first.terminated ? closingLine(text, first.end, closes) : undefined;
    if (end === undefined && !final) return undefined;
    const phrase = (fence[2] ?? "").toLowerCase() === "mermaid" ? SPOKEN.diagram : SPOKEN.code;
    return { kind: "phrase", phrase, end: end ?? text.length };
  }
  if (MATH_FENCE.test(first.text)) {
    const rest = first.text.trim().slice(2);
    const end = rest.includes("$$") ? first.end : first.terminated ? closingLine(text, first.end, (line) => line.includes("$$")) : undefined;
    if (end === undefined && !final) return undefined;
    return { kind: "phrase", phrase: SPOKEN.formula, end: end ?? text.length };
  }
  const xml = XML_BLOCK.exec(first.text);
  if (xml) {
    const tag = xml[1] ?? "promi:ui";
    const closeTag = `</${tag}>`;
    const startIndex = position + (first.text.indexOf("<"));
    const selfClosing = /^<[^>]*\/>/u.exec(text.slice(startIndex));
    const closeAt = text.indexOf(closeTag, startIndex);
    const endIndex = selfClosing ? startIndex + selfClosing[0].length : closeAt >= 0 ? closeAt + closeTag.length : undefined;
    if (endIndex === undefined && !final) return undefined;
    const end = endIndex === undefined ? text.length : lineAt(text, endIndex).end;
    return { kind: "phrase", phrase: tag === "promi:image" || tag === "promi:images" ? SPOKEN.image : SPOKEN.view, end };
  }
  if (TABLE_ROW.test(first.text)) {
    let end = first.end;
    while (end < text.length) {
      const line = lineAt(text, end);
      if (!TABLE_ROW.test(line.text)) break;
      if (!line.terminated && !final) return undefined;
      end = line.end;
    }
    if (end >= text.length && !final) return undefined;
    return { kind: "phrase", phrase: SPOKEN.table, end };
  }
  if (RULE.test(first.text.trim())) return partial ? undefined : { kind: "skip", end: first.end };
  if (HEADING.test(first.text)) {
    if (partial) return undefined;
    return { kind: "prose", text: endSentence(first.text.replace(HEADING, "").replace(/\s#+\s*$/u, "")), end: first.end, complete: true };
  }

  // Prose: a paragraph, a list item or a quote, up to a blank line or the next block.
  const parts = [stripLineMarkers(first.text, true)];
  let end = first.end;
  let complete = first.terminated || final;
  const listItem = LIST_ITEM.test(first.text);
  while (first.terminated && end < text.length) {
    const line = lineAt(text, end);
    if (!line.terminated && !final && undecided(line.text)) { complete = false; break; }
    if (line.text.trim() === "" || startsBlock(line.text)) { complete = true; break; }
    parts.push(stripLineMarkers(line.text, false));
    end = line.end;
    complete = line.terminated || final;
    if (!line.terminated) { complete = final; break; }
  }
  if (first.terminated && end >= text.length && !final) complete = false;
  const joined = parts.join(" ").replace(/\s+/gu, " ").trim();
  return { kind: "prose", text: listItem && complete ? endSentence(joined) : joined, end, complete };
}

function stripLineMarkers(line: string, first: boolean): string {
  let value = line.replace(QUOTE, "");
  if (first) value = value.replace(LIST_ITEM, "");
  return value.trim();
}

/** Headings and list items read as their own sentences. */
function endSentence(text: string): string {
  const trimmed = text.trim();
  return trimmed === "" || /[.!?…:;]["')\]*_”’]*$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "e.g", "i.e", "fig", "no", "approx", "inc", "ltd", "co", "cf", "al"]);

/**
 * Where each sentence after the first starts in prose, ignoring dots inside inline code, links and
 * URLs, decimals, initials and common abbreviations. A boundary at the very end only counts once the
 * prose is complete, since the next character decides it.
 */
export function sentenceStarts(text: string): number[] {
  const starts: number[] = [];
  let code = false;
  let bracket = 0;
  let url = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (char === "`") { code = !code; continue; }
    if (code) continue;
    if (char === "[") bracket += 1;
    else if (char === "]") { bracket = Math.max(0, bracket - 1); if (text[index + 1] === "(") { url += 1; index += 1; } continue; }
    else if (char === ")" && url > 0) { url -= 1; continue; }
    if (bracket > 0 || url > 0 || !".!?…".includes(char)) continue;
    let after = index + 1;
    while (after < text.length && ".!?…\"')]*_”’".includes(text[after] ?? "")) after += 1;
    if (after >= text.length || !/\s/u.test(text[after] ?? "")) { index = after - 1; continue; }
    let next = after;
    while (next < text.length && /\s/u.test(text[next] ?? "")) next += 1;
    if (next >= text.length) break;
    if (char === "." && !opensSentence(text[next] ?? "")) continue;
    if (char === "." && abbreviated(text.slice(0, index))) continue;
    starts.push(next);
    index = next - 1;
  }
  return starts;
}

function opensSentence(char: string): boolean {
  return !/\p{Ll}/u.test(char);
}

function abbreviated(before: string): boolean {
  const word = /([\p{L}.]+)$/u.exec(before)?.[1] ?? "";
  if (/^\p{Lu}$/u.test(word)) return true; // An initial, as in "J. Smith".
  return ABBREVIATIONS.has(word.toLowerCase());
}

/**
 * One sentence of markdown as words to say. Formatting goes, links read as their label, URLs and
 * long paths become a short phrase, and symbols read as words. Empty when nothing is left to say.
 */
export function speakable(markdown: string): string {
  let text = markdown;
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/gu, " ");
  text = text.replace(/\[\^[^\]]+\]/gu, "");
  text = text.replace(/\[([^\]]+)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/gu, (_match, label: string) => labelSpeech(label));
  text = text.replace(/<((?:https?|mailto):[^>]+)>/gu, SPOKEN.link);
  text = text.replace(/(`+)([^`]+?)\1/gu, (_match, _ticks: string, code: string) => inlineCodeSpeech(code));
  text = text.replace(/<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>/gu, " ");
  text = text.replace(/\bhttps?:\/\/[^\s)>\]]+/gu, (url) => `${SPOKEN.link}${trailing(url)}`);
  text = text.replace(/\bwww\.[^\s)>\]]+\.[a-z]{2,}[^\s)>\]]*/giu, (url) => `${SPOKEN.link}${trailing(url)}`);
  text = text.replace(/(^|[\s(])((?:~|\.{1,2})?\/[\w.@~+-]+(?:\/[\w.@~+-]*)+|~\/[\w.@~+-]*)/gu, (_match, lead: string, path: string) => {
    const end = trailing(path);
    return `${lead}${pathSpeech(path.slice(0, path.length - end.length))}${end}`;
  });
  text = text.replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/gu, "$2");
  text = text.replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\w)/gu, "$1$2");
  text = text.replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/gu, "$1$2");
  text = text.replace(/~~(.+?)~~/gu, "$1");
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/gu, "$1");
  text = text.replace(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu, " ");
  text = text.replace(/\s*(?:→|⟶|->)\s*/gu, " to ");
  text = text.replace(/\s*(?:←|<-)\s*/gu, " from ");
  text = text.replace(/\s*[—–]\s*/gu, ", ");
  text = text.replace(/≈\s*/gu, "about ").replace(/≥\s*/gu, "at least ").replace(/≤\s*/gu, "at most ");
  text = text.replace(/(\d)\s*[×x]\s*(?=\d)/gu, "$1 by ").replace(/(\d)×/gu, "$1 times");
  text = text.replace(/\s&\s/gu, " and ");
  text = text.replace(/\be\.g\.(?=\s|,)/giu, "for example").replace(/\bi\.e\.(?=\s|,)/giu, "that is");
  text = text.replace(/[*_#|<>{}[\]]/gu, " ");
  text = text.replace(/\s+([,.;:!?])/gu, "$1").replace(/([,;:])(?=[^\s\d])/gu, "$1 ");
  text = text.replace(/,\s*,/gu, ",").replace(/\s+/gu, " ").trim();
  text = text.replace(/^[,;:]\s*/u, "");
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

/** Sentence punctuation that ended up stuck to a URL or path. */
function trailing(token: string): string {
  return /[.,;:!?]+$/u.exec(token)?.[0] ?? "";
}

function labelSpeech(label: string): string {
  const trimmed = label.trim().replace(/^`+|`+$/gu, "");
  if (/^(?:https?:\/\/|www\.)/iu.test(trimmed)) return SPOKEN.link;
  if (/^(?:~|\.{1,2})?\/|^[\w.-]+\/[\w./-]+$/u.test(trimmed)) return pathSpeech(trimmed);
  return label;
}

function inlineCodeSpeech(code: string): string {
  const trimmed = code.trim();
  if (/^(?:https?:\/\/|www\.)/iu.test(trimmed)) return SPOKEN.link;
  if (/^(?:~|\.{1,2})?\/[^\s]*$|^[\w.-]+\/[\w./-]+$/u.test(trimmed)) return pathSpeech(trimmed);
  const call = trimmed.replace(/\(\)$/u, "");
  if (call.length > 40 || /[{}();=<>[\]|&$\\"'`]/u.test(call) || /\s{2,}|\n/u.test(call)) return SPOKEN.inlineCode;
  return call;
}

/** A path reads as its last part when that is short and wordy, as in "plan.md". */
function pathSpeech(path: string): string {
  const name = path.replace(/\/+$/u, "").split("/").at(-1) ?? "";
  return name.length > 0 && name.length <= 32 && /^[\w@+-][\w.@+-]*$/u.test(name) && !/^\.+$/u.test(name) ? name : SPOKEN.path;
}

/**
 * Split one sentence into chunks short enough to say quickly: at clauses (commas, semicolons,
 * colons and dashes), then at spaces. The first chunk of a reply is kept short so audio starts soon.
 */
export function chunkSentence(sentence: string, first: boolean): string[] {
  const limit = first ? FIRST_CHUNK_CHARS : MAX_CHUNK_CHARS;
  if (sentence.length <= limit) return [sentence];
  const clause = lastClauseBreak(sentence, limit, first ? 24 : Math.floor(limit / 3));
  const cut = clause ?? (first ? undefined : lastSpace(sentence, limit));
  if (cut === undefined) return first ? chunkSentence(sentence, false) : [sentence];
  const head = sentence.slice(0, cut).trim();
  const tail = sentence.slice(cut).trim();
  if (!head || !tail) return [sentence];
  return [head, ...chunkSentence(tail, false)];
}

function lastClauseBreak(text: string, limit: number, minimum: number): number | undefined {
  const pattern = /[,;:](?=\s)/gu;
  let best: number | undefined;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const cut = match.index + 1;
    if (cut > limit) break;
    // Too short a tail would just sound clipped.
    if (cut >= minimum && text.length - cut >= 12) best = cut;
  }
  return best;
}

function lastSpace(text: string, limit: number): number | undefined {
  const cut = text.lastIndexOf(" ", limit);
  return cut > limit / 3 ? cut : undefined;
}

/**
 * Turns one assistant message's growing markdown into sentences to speak, each exactly once.
 * Call `update` with the whole text so far after every change and `finish` when the message ends.
 */
export class SpeechSegmenter {
  private text = "";
  /** Raw position of the block being read. */
  private position = 0;
  /** Characters of the current prose block already spoken, and what they were. */
  private spoken = 0;
  private spokenText = "";
  private lastPhrase: string | undefined;
  private emitted = 0;

  /** Whether any sentence came from this message yet (the first is kept short). */
  constructor(private readonly firstOfReply = true) {}

  update(text: string): string[] {
    return this.read(text, false);
  }

  finish(text = this.text): string[] {
    return this.read(text, true);
  }

  private read(text: string, final: boolean): string[] {
    if (!text.startsWith(this.text.slice(0, this.position))) {
      // The text was rewritten rather than extended; never repeat what was said.
      this.text = text;
      this.position = text.length;
      this.spoken = 0;
      this.spokenText = "";
      return [];
    }
    this.text = text;
    const out: string[] = [];
    while (this.position < text.length) {
      const block = readBlock(text, this.position, final);
      if (!block) break;
      if (block.kind === "skip") {
        this.position = block.end;
        this.spoken = 0;
        this.spokenText = "";
        continue;
      }
      if (block.kind === "phrase") {
        if (this.lastPhrase !== block.phrase) this.push(out, block.phrase);
        this.lastPhrase = block.phrase;
        this.position = block.end;
        this.spoken = 0;
        this.spokenText = "";
        continue;
      }
      if (!block.text.startsWith(this.spokenText)) {
        // The text was rewritten rather than extended; never repeat what was said.
        this.position = text.length;
        this.spoken = 0;
        this.spokenText = "";
        break;
      }
      const starts = sentenceStarts(block.text).filter((start) => start > this.spoken);
      const ends = block.complete ? [...starts, block.text.length] : starts;
      for (const end of ends) {
        const sentence = speakable(block.text.slice(this.spoken, end));
        this.spoken = end;
        this.spokenText = block.text.slice(0, end);
        if (sentence) {
          this.lastPhrase = undefined;
          this.push(out, sentence);
        }
      }
      if (!block.complete) break;
      this.position = block.end;
      this.spoken = 0;
      this.spokenText = "";
    }
    return out;
  }

  private push(out: string[], sentence: string): void {
    for (const chunk of chunkSentence(sentence, this.firstOfReply && this.emitted === 0)) {
      out.push(chunk);
      this.emitted += 1;
    }
  }
}

/** A whole finished reply, as the sentences voice mode would say for it. */
export function sentencesToSpeak(markdown: string): string[] {
  return new SpeechSegmenter(true).finish(markdown);
}
