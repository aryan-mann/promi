import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fauxAssistantMessage } from '@promi/runtime/models';
import { ChatClient, ChatSession, createWebSocketTransportFactory, createProject, createProjectThread,
  updateModelProvider, selectModelProvider } from '../dist/client.mjs';
import { wait } from './native-mcp-acceptance-support.mjs';

const route = `## Saturday at the coast

Take the **09:15** from Central. The afternoon train stops at Riverside for twelve minutes, just enough time to pick up lunch at the station bakery.

| ID | Stop | Arrive | Plan |
| --- | --- | --- | --- |
| A | Central | 09:15 | Meet under the clock |
| B | Riverside | 12:06 | Pick up lunch |
| C | Harbour | 13:30 | Walk to the pier |

If the weather turns, the maritime museum is five minutes from the pier.`;
const budget = `## Weekend budget

Two tickets and lunch come to **$64**. Reserve another $12 for the museum.

- Tickets: $48\n- Lunch: $16\n- Museum: $12`;
const example = `Here's a short example:\n\n\`\`\`ts\nconst total = items.reduce((sum, item) => sum + item.price, 0);\n\`\`\`\n\nFor an empty list, the result is **0**.`;
const guide = `**Welcome to the test workspace.** These replies are scripted, not live AI. Changes to the interface appear as you edit the checkout.

- Send **table**, **list** or **code** in any chat for a fresh example.
- Visit **Coast weekend** to try project navigation and **Packing list** to open a thread.
- Highlight a phrase, or type \`@\` to link a chat, file or project coordinator.

This workspace lasts until you stop the demo.`;

export async function seedDemo(connection, paths, faux) {
  await mkdir(join(paths.workspaceDir, 'Trip notes'), { recursive: true });
  await writeFile(join(paths.workspaceDir, 'Itinerary.md'), route);
  await writeFile(join(paths.workspaceDir, 'Budget.csv'), 'Item,Amount\nTickets,48\nLunch,16\nMuseum,12\n');
  await writeFile(join(paths.workspaceDir, 'Trip notes', 'Packing list.md'), '# Packing list\n\n- [x] Tickets\n- [ ] Raincoat\n- [ ] Camera\n');
  const model = { provider: faux.provider.id, id: faux.getModel().id };
  await updateModelProvider(connection, model.provider, { enabled: true });
  await selectModelProvider(connection, model.provider, model.id);
  const client = await ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
  async function seed(name, question, answer, id) {
    const chat = id ? await ChatSession.open(client, id) : await ChatSession.create(client, { name, model });
    try {
      faux.setResponses([fauxAssistantMessage(answer)]);
      await chat.submit(question);
      await wait(() => chat.state.transcript, items => items.some(item => item.role === 'assistant' && item.status === 'complete'
        && item.content.some(part => part.type === 'text' && part.text === answer)), 'sample reply');
    } finally { await chat.dispose(); }
  }
  try {
    const project = await createProject(connection, { name: 'Coast weekend', instructions: 'A fictional trip for testing Promi.' });
    await seed(project.name, 'What still needs deciding?', 'The trains are booked. We still need to choose lunch and a rainy-day backup.', project.coordinatorChatId);
    const thread = await createProjectThread(connection, project.id, { name: 'packing', title: 'Packing list', goal: '', autostart: false });
    await seed(thread.name, 'What should I bring?', 'Pack a raincoat, a camera and a water bottle. The tickets are already saved.', thread.chatId);
    await seed('Code review', 'Show me how to total the prices.', example);
    await seed('Trip budget', 'How much should I save?', budget);
    await seed('Train itinerary', 'Can you sketch out the journey?', route);
    await seed('Start here · Demo', 'What can I try?', guide);
  } finally { await client.dispose(); }
}

export function scriptedReplies(faux) {
  const reply = context => {
    faux.appendResponses([reply]);
    const content = context.messages.findLast(message => message.role === 'user')?.content;
    const text = typeof content === 'string' ? content : content?.findLast(part => part.type === 'text')?.text ?? '';
    const body = /\btable\b/i.test(text) ? route : /\bcode\b/i.test(text) ? example : /\blist\b/i.test(text) ? budget : guide;
    return fauxAssistantMessage(body);
  };
  faux.setResponses(Array(8).fill(reply));
}
