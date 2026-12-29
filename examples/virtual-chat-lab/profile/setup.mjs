// Run only in the human's own Mac Terminal, not through the assistant.
import { existsSync, watch, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { requirePasswordVerifier } from '../../../apps/desktop/scripts/password-auth.mjs';
const root=resolve(import.meta.dirname,'../../../..');
const flag=name=>existsSync(join(root,name));
if (!/^\/private\/tmp\/vchat\.[a-zA-Z0-9]+$/.test(root) || !flag('waiting') || flag('stopped') || !process.stdin.isTTY) {
  console.error('Use your Mac Terminal while the test profile is waiting.');process.exit(1);
}
console.log('Promi • temporary test profile only');
try {
  await requirePasswordVerifier({PROMI_PROFILE_HOME:join(root,'home','profile')});
} catch {console.error('Setup cancelled.');process.exit(1);}
if(!flag('configured'))writeFileSync(join(root,'configured'),'1',{mode:0o600,flag:'wx'});
console.log('Checking the private connection…');
const watcher=watch(root,check);
const limit=setTimeout(()=>{watcher.close();console.error('Not ready yet. Ask Promi to check the trial.');},60000);
function check(){
  if (!flag('ready')&&!flag('stopped'))return;
  clearTimeout(limit);watcher.close();
  console.log(flag('stopped')?'Trial stopped.':'Ready. Open the test profile link and sign in.');
}
check();
