// Run in a temporary profile only. The private terminal runs the product's own
// first-use prompt. This launcher never accepts password input or an environment secret.
import { promisify } from 'node:util';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, statSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PasswordGate, hasPasswordVerifier, consumePasswordVerifier } from '../../../apps/desktop/scripts/password-auth.mjs';
import { startProfile, workspace } from './app.mjs';
const root = workspace();
const [port,bin] = process.argv.slice(2);
if (!/^\d{4,5}$/.test(port) || +port>65535 || bin!=='/usr/local/bin/tailscale') throw Error('Invalid trial options');
const config = { PROMI_PROFILE_HOME:join(root,'home','profile') };
const proxyEnv = {HOME:process.env.HOME,PATH:process.env.PATH,LANG:'en_US.UTF-8',TMPDIR:'/private/tmp'};
const query = (...args) => JSON.parse(execFileSync(bin,[...args,'--json'],{env:proxyEnv,timeout:10000,stdio:['ignore','pipe','ignore']}));
function preflight() {
  const ts=query('status');
  const owner=ts.User?.[ts.Self?.UserID]?.LoginName;
  const dns=ts.Self?.DNSName?.replace(/\.$/,'');
  if (!owner || ts.Self.Tags?.length || ts.BackendState!=='Running' || !dns?.endsWith('.ts.net')) throw Error('Unavailable owner');
  const state=query('serve','status');
  for(const s of [state,...Object.values(state.Foreground??{})]) {
    if(s.TCP?.[port] || [...Object.keys(s.Web??{}),...Object.keys(s.AllowFunnel??{})].some(k=>k.endsWith(':'+port))) throw Error('Occupied route');
  }
  return {owner,origin:`https://${dns}:${port}`};
}
const waiting=join(root,'waiting');
const expires = (existsSync(waiting) ? statSync(waiting).birthtimeMs : Date.now()) + 4*60*60*1000;
if (expires <= Date.now()) throw Error('Expired trial');
let app,route,watcher,stopping=false;
const mark = name=>writeFileSync(join(root,name),'1',{mode:0o600,flag:'wx'});
const timer=setTimeout(()=>void stop(),expires-Date.now());
async function stop() {
  if (stopping) return;
  stopping=true;
  clearTimeout(timer);watcher?.close();
  if (route?.pid && route.exitCode===null && route.signalCode===null) {
    const done=once(route,'exit');route.kill('SIGINT');await done;
  }
  try { await app?.close(); mark('stopped'); console.log('Trial closed.'); }
  catch { console.error('Inspect trial cleanup.');process.exitCode=1; }
}
for (const sig of ['SIGINT','SIGTERM','SIGHUP']) process.once(sig,()=>void stop());
let stage = 'owner check';
async function launch() {
  const {owner,origin}=preflight();
  const gate = new PasswordGate(consumePasswordVerifier(config));
  if (!gate.enabled) throw Error('Login required');
  stage='profile open';
  app=await startProfile({owner,origin:()=>origin,gate,secure:true});
  if(stopping) return app.close();
  stage='recheck';
  const fresh=preflight();
  if (owner!==fresh.owner || origin!==fresh.origin) throw Error('Identity changed');
  stage='bind';
  route=spawn(bin,['serve',`--https=${port}`,`http://127.0.0.1:${app.port}`],{env:proxyEnv,stdio:['ignore','pipe','ignore']});
  route.once('error',()=>void stop());
  route.once('exit',()=>{if(!stopping)void stop();});
  let checking=false;
  route.stdout.on('data',async b=>{
    if(checking || stopping || !b.toString().includes('https://')) return;
    checking=true;
    try {
      const state=query('serve','status');
      const entries=[state,...Object.values(state.Foreground??{})];
      const name=new URL(origin).host;
      if(entries.some(s=>s.AllowFunnel?.[name]) || !entries.some(s=>s.Web?.[name]?.Handlers?.['/']?.Proxy===`http://127.0.0.1:${app.port}`)) throw Error();
      // Leave the event loop free: this very process must answer each HTTPS request.
      for (const [path,expected] of [['/',200],['/__promi/connection',401],['/lab/links',401]]) {
        const {stdout:status}=await promisify(execFile)('/usr/bin/curl',['--noproxy','*','-s','--max-time','10','-o','/dev/null','-w','%{http_code}',origin+path],{env:proxyEnv,timeout:12000});
        if (+status!==expected) throw Error();
      }
      if(!stopping){mark('ready');console.log('Test profile ready:',origin);}
    } catch {console.error('Trial route verification failed.');await stop();}
  });
}
try {
  const {origin}=preflight();
  console.log('Reserved for private setup:',origin,'expires',new Date(expires).toISOString());
  const signal=join(root,'configured');
  let started=false;
  function check(){
    if(started || stopping || !existsSync(signal) || !hasPasswordVerifier(config))return;
    started=true;watcher.close();
    launch().catch(error=>{
      const frames=error.stack?.split('\n').filter(line=>line.trim().startsWith('at ')).slice(0,5).map(line=>line.match(/[a-zA-Z0-9._-]+[.](mjs|js):[0-9]+:[0-9]+/)?.[0]);
      console.error('Trial failed:',stage,error.name,error.status,frames?.join(' '));void stop();
    });
  }
  watcher=watch(root,check);
  if (!existsSync(waiting)) mark('waiting');
  check();
} catch {console.error('Trial preflight failed.');await stop();}
