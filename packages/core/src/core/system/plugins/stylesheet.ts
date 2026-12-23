/**
 * App-wide plugin stylesheets: checks that keep a plugin's CSS from loading anything over the
 * network. A stylesheet may restyle Promi's main window, but it may not import other stylesheets or
 * reference external resources; `data:` URLs and `#fragment` references are allowed.
 */

/** Larger than any reasonable theme; keeps the main window's style recalculation cheap. */
export const MAX_PLUGIN_STYLESHEET_BYTES = 256 * 1024;

/** CSS functions that take resource URLs as plain strings, so they cannot be checked like url(). */
const STRING_URL_FUNCTIONS = new Set(["image-set", "-webkit-image-set", "src", "image", "cross-fade", "-webkit-cross-fade"]);

/** Why this CSS cannot be loaded into Promi's main window, or `undefined`. */
export function pluginStylesheetProblem(css: string): string | undefined {
  if (Buffer.byteLength(css, "utf8") > MAX_PLUGIN_STYLESHEET_BYTES) {
    return `it is larger than ${String(MAX_PLUGIN_STYLESHEET_BYTES / 1024)} KB`;
  }
  if (css.includes("\u0000")) return "it is not a text file";
  // Remove comments and strings so their contents cannot hide or fake a rule. Each string is kept
  // as a placeholder so url("...") arguments can still be checked.
  const strings: string[] = [];
  let code = "";
  for (let index = 0; index < css.length;) {
    const char = css[index]!;
    if (char === "/" && css[index + 1] === "*") {
      const end = css.indexOf("*/", index + 2);
      if (end < 0) return "it has an unterminated comment";
      code += " ";
      index = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      let value = "";
      let cursor = index + 1;
      for (; cursor < css.length && css[cursor] !== char; cursor += 1) {
        if (css[cursor] === "\n") return "it has an unterminated string";
        if (css[cursor] === "\\") {
          value += css.slice(cursor, cursor + 2);
          cursor += 1;
          continue;
        }
        value += css[cursor];
      }
      if (cursor >= css.length) return "it has an unterminated string";
      code += `"${String(strings.length)}"`;
      strings.push(value);
      index = cursor + 1;
      continue;
    }
    code += char;
    index += 1;
  }
  // Outside strings an escape can spell `url(` or `@import` in a way a text check would miss.
  if (code.includes("\\")) return "it uses a backslash escape outside a string; write the characters directly";
  if (/@import\b/iu.test(code)) return "it uses @import; put all rules in this one file";
  for (const match of code.matchAll(/([a-z-]+)\(/giu)) {
    const name = match[1]!.toLowerCase();
    if (STRING_URL_FUNCTIONS.has(name)) return `it uses ${name}(), which can load external resources`;
    if (name !== "url") continue;
    const argument = /^\(\s*("(\d+)"|[^)\s]*)/u.exec(code.slice((match.index ?? 0) + name.length));
    const value = argument?.[2] !== undefined ? strings[Number(argument[2])] ?? "" : argument?.[1] ?? "";
    if (!/^(data:|#)/iu.test(value.trim())) {
      return `it references ${value.trim() ? `"${value.trim().slice(0, 80)}"` : "a resource"} with url(); only data: URLs are allowed, so styles never make network requests`;
    }
  }
  return undefined;
}
