import type { DictationHint } from "@promi/protocol";

/**
 * Dictation vocabulary as one line per word: `Supercomb = super comb, super-comb`. The part
 * before `=` is the spelling; the optional parts after it are what it tends to be heard as.
 */
export function formatVocabulary(hints: readonly DictationHint[]): string {
  return hints
    .map((hint) => hint.soundsLike.length > 0 ? `${hint.text} = ${hint.soundsLike.join(", ")}` : hint.text)
    .join("\n");
}

export function parseVocabulary(text: string): DictationHint[] {
  const hints: DictationHint[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/u)) {
    const [spelling = "", heard = ""] = line.split(/=(.*)/su, 2);
    const word = spelling.trim().slice(0, 80);
    if (!word || seen.has(word.toLocaleLowerCase())) continue;
    seen.add(word.toLocaleLowerCase());
    const soundsLike = heard
      .split(",")
      .map((phrase) => phrase.trim().slice(0, 80))
      .filter((phrase, index, all) => phrase.length > 0 && all.indexOf(phrase) === index)
      .slice(0, 10);
    hints.push({ text: word, soundsLike });
  }
  return hints.slice(0, 200);
}
