import { defineExtension, defineTool } from '@promi/runtime/plugins';
import { schema } from '@promi/runtime/native';
const result = text => ({output:[{type:'text',text}]});
export default host => {
  // Available only in this trial's private Node host. No network RPC or terminal read API.
  const panes = globalThis[Symbol.for('promi.trial.terminal')];
  if (!panes) throw Error('The private terminal host is unavailable.');
  const binding = Symbol();
  let active = true;
  host.onDispose(() => { active = false; panes.revoke(binding); });
  return defineExtension({name:'plugin.terminal-link', tools:[defineTool({
    name:'terminal_panes', description:'List the available live terminal panes, or link/restore the Codex terminal as its own interactive chat. Use link when asked to link, connect or open Codex. Checks live identity and asks for permission. No terminal text or keys are accessible to this tool.',
    parameters:schema.obj({action:schema.union([schema.lit('list'),schema.lit('link')])}),
    replay:'unsafe', executionMode:'sequential',
    async execute({action}, api, context) {
      const current = panes.discover();
      if (!current.id) return result(current.status);
      if (action==='list') return result(`Codex (${current.address}) is running in the isolated test workspace.`);
      const reply = await host.call(api,'promi.confirm',{
        title:'Link Codex in Chats?', confirmLabel:'Link Codex', timeoutSeconds:120,
        message:`Allow viewing and typing in Codex (${current.address}) from the first signed-in browser that opens it. Prompts go to your Codex account. Archive the link to disconnect. Promi won't receive terminal contents.`,
      },context);
      if (!active || !reply?.interactive || reply.confirmed!==true) return result('No terminal access granted.');
      const url = panes.link(binding,current.id);
      return result(url ? `Linked. [Open Codex](${url}) or select Codex in Chats.` : 'Pane unavailable. No link created.');
    },
  })]});
};
