import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import lua from "highlight.js/lib/languages/lua";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import plaintext from "highlight.js/lib/languages/plaintext";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

// Keep the registry near the previous supported-language set instead of eagerly
// shipping every grammar. Unsupported languages retain escaped plaintext content.
for (const [name, grammar] of Object.entries({
  xml, bash, c, cpp, csharp, css, diff, dockerfile, go, graphql, ini, java,
  javascript, json, kotlin, lua, markdown, php, plaintext, powershell, python,
  ruby, rust, sql, swift, typescript, yaml,
})) hljs.registerLanguage(name, grammar);

const aliases: Readonly<Record<string, string>> = {
  js: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript",
  py: "python", sh: "bash", shell: "bash", yml: "yaml", html: "xml",
  text: "plaintext", txt: "plaintext", md: "markdown", toml: "ini",
};

export function normalizeCodeLanguage(language: string): string {
  const name = language.toLowerCase();
  const resolved = aliases[name] ?? name;
  return hljs.getLanguage(resolved) ? resolved : "plaintext";
}

/** Only the highlighter's escaped output crosses the HTML rendering boundary. No autodetection. */
export function highlightCode(code: string, language = "plaintext"): string {
  return hljs.highlight(code, { language: normalizeCodeLanguage(language), ignoreIllegals: true }).value;
}
