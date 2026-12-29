// Owner-only trial: native Promi, independent provider sign-in and a private Codex workspace.
import { realpathSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { livePanes } from './live.mjs';
import { attachPane } from '../pane-socket.mjs';
import { createProductionBrowser, json } from '../../../apps/desktop/scripts/profile-browser.mjs';
import { createBrowserPasswordMiddleware, sessionCookie } from '../../../apps/desktop/scripts/password-auth.mjs';
import { generationMatches } from '../../../apps/desktop/scripts/lifecycle-wire.mjs';
import { createPwaIdentity } from '../../../apps/desktop/scripts/pwa-identity.mjs';
const { WebSocketServer } = createRequire(new URL('../../../packages/core/package.json', import.meta.url))('ws');
const base = realpathSync(join(import.meta.dirname,'../../../..'));
export function workspace() {
  if (!/^\/private\/tmp\/vchat\.[a-zA-Z0-9]+$/.test(base) || process.cwd() !== base || statSync(base).mode & 0o077 ||
    process.env.HOME !== join(base,'home') || realpathSync(process.env.HOME) !== process.env.HOME ||
    Object.keys(process.env).some(k=>!['PATH','HOME','TMPDIR','LANG','__CF_USER_TEXT_ENCODING'].includes(k))) throw Error('Private trial directory and clean environment required');
  return base;
}
export async function startProfile({ owner, origin, gate, secure }) {
  const root = workspace();
  if (!owner || !gate.enabled || (secure ? !/^https:\/\/[a-zA-Z0-9.-]+\.ts\.net:\d+$/.test(origin()) : !origin().startsWith('http://127.0.0.1:'))) throw Error('Require verified origin and login');
  const home = process.env.HOME;
  for (const kind of ['config','data','state','cache']) process.env[`XDG_${kind.toUpperCase()}_HOME`] = join(home,kind);
  Object.assign(process.env, {
    PROMI_PROFILE_HOME:join(home,'real-profile'), PROMI_SHARED_AGENTS_DIR:join(home,'real-agents'),
    PROMI_RUNTIME_REGISTRY_DIR:join(home,'registry'), PROMI_PLUGIN_DIRS:join(import.meta.dirname,'plugins'),
    PROMI_MAIN_CHAT_GREETING:'0',
  });
  const { openNativeApplication, createAppPaths } = await import('../../../packages/core/dist/native-bootstrap.mjs');
  const generation = randomUUID();
  const rendererOutput = join(root,'src/apps/desktop/out/renderer');
  const wss = new WebSocketServer({ noServer:true, maxPayload:50000, perMessageDeflate:false });
  let lab, app, host, privatePanes, accepting = true;
  async function close() {
    accepting = false;
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    try { await host?.close(); } finally {
      try { await app?.close(); } finally {
        if (lab) { await lab.close(); rmSync(privatePanes,{recursive:true,force:true}); }
      }
    }
  }
  try {
    const paths=createAppPaths();
    if (paths.root!==process.env.PROMI_PROFILE_HOME || paths.workspaceDir!==join(process.env.PROMI_SHARED_AGENTS_DIR,'workspace')) throw Error('Unexpected trial paths');
    privatePanes=mkdtempSync(join(root,'preview-'));
    lab=await livePanes(root,privatePanes,origin);
    app=await openNativeApplication({paths});
    const {fetchCoreStateSection}=await import('../../../packages/core/dist/client.mjs');
    const models=(await fetchCoreStateSection(app.connection,'models')).state.modelProviders;
    const plugins=(await fetchCoreStateSection(app.connection,'settings')).state.plugins;
    const terminal=plugins.find(p=>p.id==='terminal-link');
    if (!models.some(m=>m.id==='openai' && m.supportsOAuth) || !terminal) throw Error('Account setup or terminal registration unavailable');
    console.log('Native trial: OpenAI sign-in available; provider connected:',models.some(m=>m.configured),'; terminal plugin enabled:',terminal.enabled);
    const authorize = req => accepting && req.headers['tailscale-user-login'] === owner &&
      !('tailscale-user-tags' in req.headers) && !('tailscale-funnel-request' in req.headers) &&
      (!req.headers.origin || req.headers.origin === origin()) &&
      (!req.headers['sec-fetch-site'] || ['same-origin','none'].includes(req.headers['sec-fetch-site']) ||
        (req.method==='GET' && req.headers['sec-fetch-mode']==='navigate'));
    const cookie = req => sessionCookie(req, secure, origin());
    const passwordAuthorized = req => gate.authorized(cookie(req));
    host = createProductionBrowser({
      fixedGeneration:generation, rendererOutput, getConnection:()=>app.connection,
      origin, trustedProxyOrigin:secure ? origin() : undefined,
      authorize:async req=>authorize(req), passwordAuthorized,
      passwordMiddleware:createBrowserPasswordMiddleware(gate,{secure,origin}),
      guardWebSocket(req,socket,disconnect) {
        gate.protectSocket(cookie(req),socket,disconnect);
        socket.prependListener('data',()=>{if (!authorize(req)) disconnect();});
      },
      pwaIdentity:createPwaIdentity({directory:join(home,'pwa-identities'),origin,rendererOutput:()=>rendererOutput,
        authorized:passwordAuthorized,generation:()=>generation,defaultName:'Promi Test'}),
      hostRequest:async (req,res)=>{
        if (req.url.split('?')[0] === '/callback') { json(res,404,{}); return true; }
        if (req.url !== '/lab/links') return false;
        if (!passwordAuthorized(req)) { json(res,401,{}); return true; }
        if (req.method==='GET') { json(res,200,lab.catalog('GET')); return true; }
        if (req.method!=='POST' || req.headers.origin !== origin() || req.headers['content-type'] !== 'application/json' ||
          !generationMatches(req.headers['x-promi-generation'],generation)) { json(res,403,{});return true; }
        try {
          const chunks=[]; let bytes=0;
          for await (const part of req) { if ((bytes+=part.length)>4096) {json(res,413,{});return true;} chunks.push(part); }
          const edit=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const data = ['pin','archive','rename'].includes(edit?.kind) && lab.catalog('POST',edit);
          json(res,data?200:400,data || {});
        } catch {json(res,400,{});}
        return true;
      },
      paneUpgrade(id,req,socket,head) {
        if (!authorize(req) || !passwordAuthorized(req) || wss.clients.size>=6 || !lab.authorize(id,cookie(req))) return socket.destroy();
        attachPane(wss,lab,id,req,socket,head);
      },
      unsupportedReason:'Temporary test profile. Maintenance is unavailable.',
    });
    const port=await host.listen({host:'127.0.0.1',port:0});
    return { port,close };
  } catch (err) {await close();throw err;}
}
