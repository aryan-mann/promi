import { paneTransport } from "./panes.mjs";
import { readFileSync, writeFileSync, statSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { scriptedResponses } from "./fixture.mjs";
const lab = import.meta.dirname;
const cmd = JSON.parse(readFileSync(join(lab, "commands.json")));
export async function prepare() {
  const home = realpathSync(process.env.HOME);
  if (process.env.PROMI_SCRATCH_BROWSER_WORKER !== "1" || !/^\/private\/tmp\/promi-browser-[\w-]+$/.test(home))
    throw Error("Scratch browser only");
  return startLab(home);
}
export function previewLab(home) {
  if (
    !/^\/private\/tmp\/vchat\.[a-zA-Z0-9]+\/preview-[a-zA-Z0-9]+$/.test(home) ||
    realpathSync(home) !== home ||
    statSync(home).mode & 0o077
  )
    throw Error("Expected private preview home");
  return startLab(home);
}
async function startLab(home) {
  const replies = await scriptedResponses();
  const transport = await paneTransport(home, ({ root, cwd, add, targets, hc }) => {
    const sb = join(root, "loopback.sb");
    writeFileSync(sb, readFileSync(join(lab, "codex.sb"), "utf8").replace("PORT", String(replies.port)));
    add(
      "partner--codex--link",
      "Codex",
      "/bin/sh",
      join(lab, "codex.sh"),
      cwd,
      sb,
      String(replies.port),
      cmd.codex,
    );
    const agent = [...targets.values()][0];
    if (hc("get", agent.address).status?.state !== "idle") hc("wait", agent.address, "--timeout", "6", "--json");
    console.log("Codex startup state:", hc("get", agent.address).status?.state);
    add(
      "vchat-echo",
      "Echo test",
      "/bin/sh",
      "-c",
      'printf "Ready for input.\\n"; while IFS= read -r line; do [ "$line" != finish ] || exit 0; printf "Received: %s\\n" "$line"; done',
    );
  }, () => replies.close(), fixtureInput);
  const { catalog, attach } = transport;
  async function install(page, origin) {
    await page.route(origin + "/lab/links", (route) => {
      const req = route.request();
      if (req.frame() !== page.mainFrame()) return route.abort();
      const result = catalog(req.method(), req.method() === "POST" ? req.postDataJSON() : null);
      return result ? route.fulfill({ json: result }) : route.abort();
    });
    await page.routeWebSocket(origin.replace("http:", "ws:") + "/lab/terminal/*", (ws) =>
      attach(decodeURIComponent(new URL(ws.url()).pathname.split("/").at(-1)), ws),
    );
  }
  return { ...transport, replies, install };
}

// Only the old scripted browser fixtures limit Codex to a line of plain text.
function fixtureInput(target, data) {
  if (data === undefined) return false;
  if (target.label !== "Codex") return true;
  const text = data.replace(/^\x1b\[200~|\x1b\[201~$/g, "");
  // xterm may answer a focus or device query without a user keystroke.
  if (text.startsWith("\x1b")) return;
  const length = target.length ?? 0;
  if (text === "\r" && length) target.length = 0;
  else if (text === "\x7f" && length) target.length = length - 1;
  else if (length + text.length <= 1200 && /^[\p{L}\p{N} .,?'":;()_-]+$/u.test(text) &&
    (length || /^[\p{L}\p{N}]/u.test(text))) target.length = length + text.length;
  else return false;
  return true;
}
