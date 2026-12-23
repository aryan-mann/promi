/** Static standalone human page. Never imports React/app state, tools, provider catalogs or storage. */
export function humanPrivatePage(nonce: string, csrf: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Private Vault conversion</title>
<body><main><h1>Private Vault conversion — standalone</h1>
<p>The normal app and models are closed for this private profile. This page does not sign in to any account or select a provider.</p>
<form id="login"><label>Private host login <input name="password" type="password" autocomplete="off" required maxlength="1024"></label><button>Log in</button></form>
<section id="review" hidden><h2>Review fixed profile and source/configuration snapshot</h2><pre id="snapshot"></pre>
<p>Only entries survive. Old consumer bindings/grants, hardware and identities do not. A new Vault ID is minted; the destination is left locked. References, digests and grants are not remapped. Native 1.5 sources must be genuinely reselected in the normal app later; no provider is auto-selected.</p>
<form id="convert">
<label id="reauth" hidden><input type="radio" name="action" value="convert" required> Authenticate source and reseal once</label><br>
<label id="recovery" hidden><input type="radio" name="action" value="finish-sealed-recovery" required> Finish the exact durable sealed receipt (recovery only; no password)</label><br>
<div id="passwords" hidden><label>Source Vault password <input name="sourcePassword" type="password" autocomplete="off" maxlength="1024"></label><br>
<label>New destination Vault password <input name="destinationPassword" type="password" autocomplete="off" maxlength="1024"></label><br></div>
<label><input name="consent" type="checkbox" required> <span id="consent"></span></label><br>
<button id="submit">Perform exactly this one reviewed action</button></form>
<button id="cancel" type="button">Cancel and close private stage</button></section>
<p role="status" id="status">Enter passwords only here, never in chat. If host login is unavailable, close this page and perform human host setup.</p></main>
<script nonce="${nonce}">
(() => {
 const csrf = ${JSON.stringify(csrf)};
 const base = '/__humanprivate';
 const status = document.getElementById('status');
 let review;
 let sent = false;
 async function post(path, value) {
  return fetch(base + path, {method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error',
    headers:{'Content-Type':'application/json','X-Promi-Private-CSRF':csrf}, body:JSON.stringify(value)});
 }
 document.getElementById('login').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.currentTarget;
  const data = new FormData(form); form.reset();
  const value = {password:data.get('password')}; data.delete('password');
  try {
   const response = await post('/login', value); value.password = '';
   if (!response.ok) throw new Error();
   const result = await fetch(base + '/review', {credentials:'same-origin',cache:'no-store',redirect:'error'});
   if (!result.ok) throw new Error(); review = await result.json();
   document.getElementById('snapshot').textContent = JSON.stringify({profile:review.profile,source:review.source,snapshot:review.snapshot}, null, 2);
   document.getElementById('consent').textContent = review.consent;
   const canConvert = review.actions.includes('convert');
   const canFinish = review.actions.includes('finish-sealed-recovery');
   document.getElementById('reauth').hidden = !canConvert;
   document.querySelector('[value="convert"]').disabled = !canConvert;
   document.getElementById('passwords').hidden = !canConvert;
   document.getElementById('recovery').hidden = !canFinish;
   document.querySelector('[value="finish-sealed-recovery"]').disabled = !canFinish;
   form.hidden = true; document.getElementById('review').hidden = false;
   status.textContent = 'Review all fixed paths and hashes, then explicitly choose one action.';
  } catch { value.password = ''; status.textContent = 'Private login unavailable or failed. No automatic setup or retry.'; }
 });
 document.getElementById('convert').addEventListener('submit', async event => {
  event.preventDefault(); if (sent || !review) return;
  const form = event.currentTarget; const data = new FormData(form); form.reset();
  const value = {action:data.get('action'),review:review.id,consent:review.consent};
  if (value.action === 'convert') {
   value.sourcePassword = data.get('sourcePassword'); value.destinationPassword = data.get('destinationPassword');
  }
  data.delete('sourcePassword'); data.delete('destinationPassword');
  sent = true; document.getElementById('submit').disabled = true;
  status.textContent = 'One private conversion in progress. Cancel remains available.';
  try {
   const pending = post('/convert',value);
   delete value.sourcePassword; delete value.destinationPassword;
   const response = await pending;
   status.textContent = response.ok ? 'Completed; destination locked. Close this page. Open the normal app separately and genuinely reselect native sources.' : 'No success certified. Stage closed; the human host must inspect private state before deciding recovery. An error does not prove nothing committed. No automatic retry.';
  } catch { status.textContent = 'Private stage unavailable; inspect while stopped. No automatic retry.'; }
 });
 document.getElementById('cancel').addEventListener('click', async () => {
  sent = true; document.getElementById('submit').disabled = true;
  try { await post('/cancel',{}); } catch {}
  status.textContent = 'Private stage closed. Any durable conversion fence remains for explicit human recovery.';
 });
})();
</script></body></html>`;
}
