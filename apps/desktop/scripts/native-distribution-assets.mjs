// Core-dist relative. One required-file contract for slots, CLI and Electron.
// Only reviewed built-ins, never discovery from a profile or installed tree.
function pluginFiles(name, ...resources) {
  return ["plugin.json", "README.md", "com.promi/tools/main.mjs", ...resources]
    .map(file => `built-in-plugins/${name}/${file}`);
}
export const nativeDistributionAssets = Object.freeze([
  "native-bootstrap.mjs",
  "native-electron.mjs",
  ...pluginFiles("todo-board", "com.promi/ui/board.html", "skills/kanban-todo/SKILL.md"),
  ...pluginFiles("terminal-link", "com.promi/terminal.html", "com.promi/attach.py"),
  ...pluginFiles("time-awareness"),
  ...pluginFiles("computer-use"),
  ...pluginFiles("discord", "docs/index.md", "docs/setup.md", "skills/discord-conversations/SKILL.md"),
  ...pluginFiles("pi-web-search"),
]);
