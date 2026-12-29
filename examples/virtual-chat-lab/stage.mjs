// Apply only to a disposable, already built snapshot. No production routes or test switches.
import { cp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const [snapshot, xterm] = process.argv.slice(2);
const root = await realpath(snapshot);
if (!/^\/private\/tmp\/vchat\.[\w-]+\/src$/.test(root) || (await stat(join(root, ".git")).catch(() => null)))
  throw Error("Need a disposable source copy");
const desktop = join(root, "apps/desktop");
const ui = join(desktop, "src/renderer");
const lab = import.meta.dirname;
if (JSON.parse(await readFile(join(xterm, "package.json"), "utf8")).version !== "6.0.0")
  throw Error("Expected xterm 6");
await cp(xterm, join(desktop, "node_modules/@xterm/xterm"), { recursive: true });
await cp(join(lab, "ui"), join(ui, "virtual"), { recursive: true });
await cp(lab, join(root, "examples/virtual-chat-lab"), { recursive: true });
async function inject(file, changes) {
  const contents = execFileSync("git", ["show", `dc7b8b8:apps/desktop/src/renderer/${file}`], {
    cwd: lab,
    encoding: "utf8",
  });
  let next = contents;
  for (const [from, to] of changes) {
    if (next.split(from).length !== 2) throw Error(`Unexpected source: ${file} ${from}`);
    next = next.replace(from, () => to);
  }
  await writeFile(join(ui, file), next);
}
await inject("App.tsx", [
  ["import { ChatList }", 'import { LinkedRows, LinkedPage } from "./virtual/linked.js";\nimport { ChatList }'],
  [
    "const routeChatId = projectMatch",
    'const virtualId = appPage === "chat" && requestedChatId?.startsWith("v:") ? requestedChatId : undefined;\n  const routeChatId = projectMatch',
  ],
  [
    "useSessionTrajectory(connection, trajectorySessionId)",
    "useSessionTrajectory(connection, virtualId ? undefined : trajectorySessionId)",
  ],
  ['conversation: appPage === "chat",', 'conversation: appPage === "chat" && !virtualId,'],
  ["if (reusable !== activeSessionId)", "if (virtualId || reusable !== activeSessionId)"],
  [
    "[activeSessionId, bootstrap, chatRecords, createChat, navigateToChat]",
    "[activeSessionId, bootstrap, chatRecords, createChat, navigateToChat, virtualId]",
  ],
  ["active={profileSessionId !== undefined", "active={!virtualId && profileSessionId !== undefined"],
  [
    "<PluginSidebarEntries",
    "<LinkedRows active={virtualId} open={selectChat} />\n              <PluginSidebarEntries",
  ],
  ["          activeChatId={activeSessionId}\n", "          activeChatId={virtualId ?? activeSessionId}\n"],
  ["canvasAvailable={Boolean(activeSessionId)}", "canvasAvailable={!virtualId && Boolean(activeSessionId)}"],
  [
    "<ConversationPageContent value={",
    "<ConversationPageContent value={virtualId ? <LinkedPage key={virtualId} id={virtualId} leave={() => void router.navigate({to: AppRoute.Chat,search:{}})} /> :",
  ],
]);
await inject("app/use-route-synchronization.ts", [
  ["if (routeIsLoading ||", 'if (routeChatId?.startsWith("v:")) return;\n    if (routeIsLoading ||'],
]);
const bin = (name) => execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim();
await writeFile(
  join(root, "examples/virtual-chat-lab/commands.json"),
  JSON.stringify({ hc: bin("hc"), codex: bin("codex"), python: bin("python3") }),
);
