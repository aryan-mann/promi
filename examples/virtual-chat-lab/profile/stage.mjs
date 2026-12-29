// Stage the full renderer and its test-only socket branch in a disposable snapshot.
import { readFile, writeFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const [source, xterm] = process.argv.slice(2);
const root = await realpath(source);
if (!/^\/private\/tmp\/vchat\.[a-zA-Z0-9]+\/src$/.test(root) || await stat(join(root,'.git')).catch(()=>null)) throw Error('Need a disposable build');
execFileSync(process.execPath,[join(import.meta.dirname,'../stage.mjs'),root,xterm]);
const desktop = join(root,'apps/desktop');
function replace(text, before, after) {
  if (text.split(before).length !== 2) throw Error('Unexpected snapshot');
  return text.replace(before, () => after);
}
// Add just one upgrade route. It runs after the same authorization and origin/generation checks as Pi.
const original = await readFile(join(desktop,'scripts/lifecycle-browser.mjs'),'utf8');
let server = replace(original, 'createProductionBrowser({ supervisor,', 'createProductionBrowser({ paneUpgrade, supervisor,');
server = replace(server, 'if (!/^\\/(?:pi|app\\/socket\\.io)(?:\\/|$)/.test(url.pathname))',
  'const pane = /^\\/lab\\/terminal\\/v%3A[0-9a-f-]{36}$/.test(url.pathname);\n      if (!pane && !/^\\/(?:pi|app\\/socket\\.io)(?:\\/|$)/.test(url.pathname))');
const point = 'const target = proxyTarget(request.url, core.httpOrigin);';
server = replace(server,point,`if (pane) {
        if (!guardWebSocket || !paneUpgrade) return reject("403 Forbidden");
        guardWebSocket(request, socket, () => socket.destroy());
        if (!socket.destroyed) paneUpgrade(decodeURIComponent(url.pathname.split("/").at(-1)), request, socket, head);
        return;
      }
      ${point}`);
await writeFile(join(desktop,'scripts/profile-browser.mjs'),server);
for (const name of ['linked','terminal']) {
  const path = join(desktop,`src/renderer/virtual/${name}.tsx`);
  const source = 'import { pageGeneration } from "@promi/client";\n'+await readFile(path,'utf8');
  const patched = name === 'linked' ? replace(source,'headers: { "Content-Type": "application/json" }','headers: { "Content-Type": "application/json", "X-Promi-Generation": pageGeneration() ?? "" }') :
    replace(source,'${encodeURIComponent(id)}`','${encodeURIComponent(id)}?promiGeneration=${encodeURIComponent(pageGeneration() ?? "")}`');
  await writeFile(path, patched);
}
