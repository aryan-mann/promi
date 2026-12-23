import { highlightCode, normalizeCodeLanguage } from "../code-highlighting.js";
type LanguageName = string;
const FILE_LANGUAGE_OVERRIDES: Readonly<Record<string, LanguageName>> = {
  dockerfile: "dockerfile",
  makefile: "plaintext",
  "cmakelists.txt": "plaintext",
};

const EXTENSION_LANGUAGE_OVERRIDES: Readonly<Record<string, LanguageName>> = {
  h: "c",
  hpp: "cpp",
  mjs: "javascript",
  cjs: "javascript",
  mts: "typescript",
  cts: "typescript",
};

export function canvasCodeLanguage(name: string): LanguageName {
  const basename = name.split(/[\\/]/u).at(-1)?.toLowerCase() ?? "";
  const overridden = FILE_LANGUAGE_OVERRIDES[basename];
  if (overridden) return overridden;
  const extension = basename.includes(".") ? (basename.split(".").at(-1) ?? "") : basename;
  return normalizeCodeLanguage(EXTENSION_LANGUAGE_OVERRIDES[extension] ?? extension);
}

export function highlightCanvasCode(content: string, name: string): string {
  return highlightCode(content, canvasCodeLanguage(name));
}

export function CanvasCode({ content, name }: { readonly content: string; readonly name: string }) {
  const language = canvasCodeLanguage(name);
  return (
    <div className="canvas-file-body canvas-code" data-lang={language}>
      <pre><code dangerouslySetInnerHTML={{ __html: highlightCanvasCode(content, name) }} /></pre>
    </div>
  );
}
