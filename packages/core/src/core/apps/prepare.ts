import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { appLibraryVersions } from "./assets.js";
import type { AppPaths } from "@promi/config";
import { MAX_HTML_PREVIEW_BYTES, promiUiInputSchema, runtimeAppSchema, type PromiUiInput, type PromiUiNode, type RuntimeApp } from "@promi/protocol";
import { detectImageContentType } from "../filesystem/local-images.js";
import { catalog, component, preset } from "./catalog.js";
import { runtimeLibraries } from "./libraries.js";
import { compileApp } from "./compiler.js";

export interface RuntimeAppHost {
  paths: AppPaths;
  resolveFile(sessionId: string, path: string): string;
}
export interface PreparedRuntimeApp { html: string; title: string; fingerprint: string; tools: string[]; libraries?: string[] }

function bytes(resolve: () => string, limit: number) {
  const path = resolve();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error(`Expected a regular file of at most ${limit} bytes`);
    const data = Buffer.alloc(stat.size);
    let n = 0;
    while (n < data.length) {
      const count = readSync(fd, data, n, data.length - n, null);
      if (!count) throw new Error("File changed during read");
      n += count;
    }
    const after = lstatSync(path);
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs ||
        realpathSync(path) !== path || resolve() !== path) throw new Error("File changed during read");
    return data;
  } finally { closeSync(fd); }
}
function image(resolve: () => string, limit: number) {
  const data = bytes(resolve, limit);
  const type = detectImageContentType(data);
  if (!type) throw new Error("Use a PNG, JPEG, WebP, AVIF or GIF image");
  return { data, type };
}
const script = (text: string) => text.replace(/<\/script/giu, match => `<\\/${match.slice(2)}`).replaceAll("<!--", "\\x3c!--");
const literal = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

// An opaque outer document with frame-src 'none' also constrains navigation of
// its srcdoc child. Never give generated code the capability URL or host token.
function container(document: string, scripts: number) {
  const prefix = `<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div>`;
  const bootstrap = scripts ? `
function start(event){
  if(event.source!==parent || event.data?.type!=='promi:runtime-start')return;
  const code=event.data.libraries;
  if(!Array.isArray(code)||code.length!==${scripts}||!code.every(s=>typeof s==='string'))return;
  removeEventListener('message',start);
  const port=event.ports[0];
  if(port)frame.addEventListener('load',()=>frame.contentWindow.postMessage({type:'promi:runtime-connect'},'*',[port]),{once:true});
  frame.srcdoc=${literal(prefix)}+code.map(s=>'\\x3cscript>'+s+'\\n\\x3c/script>').join('')+${literal(document)};
}
addEventListener('message',start);` : `frame.srcdoc=${literal(document)};`;
  return `<!doctype html><meta charset="utf-8"><style>body{margin:0}iframe{display:block;border:0;width:100%;height:100dvh}</style>
<iframe title="App content" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>
const frame=document.querySelector('iframe');${bootstrap}
</script>`;
}
export function prepareRuntimeApp(host: RuntimeAppHost, id: string, input: RuntimeApp, theme: "dark" | "light" = "light"): PreparedRuntimeApp {
  const app = runtimeAppSchema.parse(input);
  const args = app.args ?? {};
  const hash = createHash("sha256").update(JSON.stringify(app));
  const assets = new Set(app.images ?? []);
  let tools = [...new Set(app.tools ?? [])];
  let source: string;
  let html = false;
  let title = "App";
  switch (app.type) {
    case "jsx": source = app.source; break;
    case "app": {
      html = /\.html?$/iu.test(app.path);
      if (html && (tools.length || app.args || assets.size)) throw new Error("HTML is self-contained; use JSX for arguments, images or tools");
      const data = bytes(() => host.resolveFile(id, app.path), html ? MAX_HTML_PREVIEW_BYTES : 512 * 1024);
      title = basename(app.path);
      source = new TextDecoder("utf-8", { fatal: true }).decode(data);
      break;
    }
    case "preset": {
      const entry = preset(host.paths, app.name);
      entry.schema.parse(args);
      hash.update(JSON.stringify(entry.metadata));
      if (tools.some(name => !entry.metadata.tools.some(allowed => allowed === name))) throw new Error("Preset does not declare that tool");
      tools = app.tools ? tools : entry.metadata.tools;
      if (Array.isArray(args.images)) for (const path of args.images) {
        if (typeof path !== "string" || !path.startsWith("/")) throw new Error("Use absolute paths for args.images");
        assets.add(path);
      }
      source = entry.source();
      title = app.name;
      break;
    }
  }
  if (tools.some(name => name !== "this_thread" && name !== "schedule")) throw new Error("Unsupported app tool. See promi://apps/tools.md");
  if (assets.size > 24) throw new Error("Use at most 24 images");
  hash.update(source);
  let document = source;
  let libraries: string[] = [];
  if (!html) {
    const modules = new Set<string>();
    const compiled = compileApp(source, name => {
      const text = component(host.paths, name);
      hash.update(JSON.stringify([name, text]));
      return text;
    }, id => modules.add(id));
    libraries = appLibraryVersions(modules);
    hash.update(JSON.stringify(libraries));
    const images: Record<string, string> = {};
    let budget = 10 * 1024 * 1024;
    for (const path of assets) {
      const { data, type } = image(() => host.resolveFile(id, path), budget);
      budget -= data.length;
      hash.update(createHash("sha256").update(data).digest());
      images[path] = `data:${type};base64,${data.toString("base64")}`;
    }
    const options = literal({ args, images, tools });
    document = `<script>document.documentElement.dataset.theme=${literal(theme)};window.__promiMount(${script(compiled)},JSON.parse(${literal(options)}))</script></body></html>`;
  }
  const result = container(document, libraries.length);
  if (Buffer.byteLength(result) > MAX_HTML_PREVIEW_BYTES) throw new Error("App exceeds preview size; use fewer or smaller images");
  return { html: result, libraries, fingerprint: hash.digest("hex"), tools, title: app.title ?? title.slice(0, 240) };
}

export function inspectPromiUi(host: RuntimeAppHost, id: string, value: PromiUiInput): Record<string, unknown> {
  const input = promiUiInputSchema.parse(value);
  if (input.type === "list") return { ...catalog(host.paths), libraries: runtimeLibraries, guide: "promi://apps/libraries.md" };
  if (input.type === "describe") return preset(host.paths, input.name).metadata;
  function inspect(node: PromiUiNode): void {
    switch (node.type) {
      case "column": case "row":
        node.children.forEach((child, i) => {
          try { inspect(child); } catch (e) { throw new Error(`children[${i}]: ${e instanceof Error ? e.message : "Invalid item"}`); }
        });
        return;
      case "markdown": return;
      case "image": image(() => host.resolveFile(id, node.path), 25 * 1024 * 1024); return;
      case "file":
        if (!lstatSync(host.resolveFile(id, node.path)).isFile()) throw new Error("Expected a file");
        return;
      default: prepareRuntimeApp(host, id, node);
    }
  }
  inspect(input);
  return { presented: true };
}
