import { existsSync, mkdirSync, watch, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { paneTransport } from '../panes.mjs';
const bridge = Symbol.for('promi.trial.terminal');
export async function livePanes(root, privatePanes, origin) {
  const client=join(root,'client');
  for (const path of [client,join(client,'auth'),join(client,'tmp')]) {
    mkdirSync(path,{recursive:true,mode:0o700});
    if (realpathSync(path)!==path || statSync(path).mode & 0o077) throw Error('Private Codex home required');
  }
  const marker=join(client,'signed-in');
  let watcher, grant, closing=false, started=false, check;
  const lab = await paneTransport(privatePanes, ({cwd,add,cmd})=>{
    const argv=[join(import.meta.dirname,'codex-run'),cwd,client,realpathSync(cmd.codex),join(import.meta.dirname,'codex.sb')];
    check=()=>{
      if (closing || started || !existsSync(marker)) return;
      if (spawnSync('/bin/sh',[...argv,'login','status'],{cwd,env:{PATH:'/usr/bin:/bin'},stdio:'ignore',timeout:8000}).status!==0) return;
      started=true;
      try { add('partner--codex--link','Codex','/bin/sh',...argv); }
      catch { console.error('Could not open the signed-in Codex pane.'); }
    };
    watcher=watch(client,check); check();
  },()=>watcher?.close());
  function discover(){
    check();
    for (const [id,t] of lab.targets) if (!closing && lab.valid(t)) return {id,address:t.address};
    return {status:started?'The Codex pane ended; do not start another session.':'Codex is not signed in to the trial yet. Finish private Mac sign-in first. Never send credentials here.'};
  }
  function revoke(){ grant=undefined; lab.revoke(); }
  const access=Object.freeze({discover,link(binding,id){
    if (!id || discover().id!==id) return;
    const row=lab.catalog('POST',{kind:'link',pane:'Codex'})?.chats.find(c=>!c.archived);
    if (!row) return;
    revoke(); grant={id:row.id,binding};
    return `${origin()}/?chat=${encodeURIComponent(row.id)}`;
  },revoke(binding){if(grant?.binding===binding) revoke();}});
  globalThis[bridge]=access;
  return {
    attach:lab.attach,
    authorize(id,session){
      if(!session || !grant || grant.id!==id || !discover().id) return false;
      grant.session ??= session;
      return grant.session===session;
    },
    catalog(method,edit){
      const state=lab.catalog(method,edit);
      if (state && grant && !state.chats.some(c=>c.id===grant.id && !c.archived)) revoke();
      return state;
    },
    async close(){closing=true;watcher.close();revoke();delete globalThis[bridge];await lab.close();},
  };
}
