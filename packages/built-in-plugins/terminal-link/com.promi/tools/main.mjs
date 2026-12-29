import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, constants, realpath, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { schema } from "@promi/runtime/native";
import { defineExtension, defineTool, registerNativePluginChannels } from "@promi/runtime/plugins";
import { view } from "./viewer.mjs";

const run = promisify(execFile);
const address = /^t[a-z0-9]{1,20}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const result = text => ({ output: [{ type: "text", text }] });
const errors = {
  hc: "Install hc and make it available on Promi’s PATH.",
  python: "Terminal needs Python 3 with Unix PTY support on Promi’s PATH.",
  server: "Cannot verify a running local hc server. Check hc server status.",
  inspect: "Cannot verify local process identities. Check access to ps and hc.",
  stale: "The pane changed or is unavailable. List panes again before linking.",
  ended: "The terminal program exited.",
  busy: "Already open. Close the other terminal view first.",
  exit: "The hc viewer exited. Reopen the terminal to attach again.",
  disconnect: "Terminal disconnected. Check what arrived before typing again.",
};

async function executable(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    try {
      const file = await realpath(join(dir, name));
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) return file;
    } catch { /* Not an executable here. */ }
  }
  throw name === "hc" ? "hc" : "python";
}

async function tools(root, signal) {
  const hc = await executable("hc"), python = await executable("python3");
  const helper = join(root, "com.promi", "attach.py");
  const env = { TERM: "xterm-256color", COLORTERM: "truecolor", LC_ALL: "C" };
  for (const key of ["HOME", "PATH", "TMPDIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR",
    "XDG_DATA_HOME", "HC_SESSION", "HC_SOCKET", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // Even `hc server status` can auto-start hc. Resolve the existing local
  // session first and pin every subprocess to the same socket path.
  const session = env.HC_SESSION || "default";
  if (!/^[a-zA-Z0-9_-]+$/.test(session)) throw "server";
  const state = env.XDG_STATE_HOME || join(env.HOME || "", ".local/state");
  env.HC_SOCKET ??= env.HC_SESSION ? undefined : env.HC_TERMINAL_SOCKET;
  env.HC_SOCKET ??= env.XDG_RUNTIME_DIR ? join(env.XDG_RUNTIME_DIR, "herdr-core", session + ".sock")
    : join(state, "herdr-core", session, session + ".sock");
  if (!isAbsolute(env.HC_SOCKET)) throw "server";
  const options = { signal, env, cwd: "/", timeout: 4000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 };
  try {
    await run(python, ["-I", "-B", "-S", helper, "--check"], options);
  } catch { throw "python"; }
  return { hc, python, helper, env, options };
}

async function metadata(client, args, failure) {
  try {
    const { stdout } = await run(client.hc, args, client.options);
    return JSON.parse(stdout);
  } catch { throw failure; } // Neither child output nor execFile errors belong in chat.
}

async function server(client) {
  const path = client.env.HC_SOCKET;
  const info = await stat(path, { bigint: true }).catch(() => null);
  if (!info?.isSocket()) throw "server";
  const socket = `${info.dev}:${info.ino}:${info.birthtimeNs}`;
  await new Promise((resolve, reject) => {
    const probe = createConnection({ path, signal: client.options.signal });
    const fail = () => { probe.destroy(); reject("server"); };
    probe.setTimeout(1000, fail).once("error", fail).once("connect", () => { probe.destroy(); resolve(); });
  });
  const state = await metadata(client, ["server", "status", "--json"], "server");
  if (!positive(state?.pid) || state.running === false) throw "server";
  return { pid: state.pid, core: state.core?.id ?? state.id, instance: state.instance, socket };
}

async function processes(client) {
  // PID, parent and start time only: never request argv, environment or a TTY dump.
  try {
    const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid=,lstart="], client.options);
    const rows = new Map();
    for (const line of stdout.trim().split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (match) rows.set(+match[1], { parent: +match[2], birth: match[3].trim() });
    }
    const protectedPids = new Set();
    for (let pid = process.pid; pid > 1; pid = rows.get(pid).parent) {
      if (!rows.has(pid) || protectedPids.has(pid)) throw "inspect";
      protectedPids.add(pid);
    }
    return { rows, protectedPids };
  } catch { throw "inspect"; }
}

const manager = /^(?:promi|hc|herdr(?:-core)?|tmux|zellij)(?:[-_. ]|$)/i;
function eligible(pane, client, tree) {
  if (typeof pane?.address !== "string" || !address.test(pane.address) || pane.state !== "live" ||
      !positive(pane.pid) || !positive(pane.created_ms) || !tree.rows.has(pane.pid) || tree.protectedPids.has(pane.pid)) return false;
  if (pane.address === client.env.HC_TERMINAL_ID || manager.test(pane.name ?? "")) return false;
  const program = pane.argv?.[0] ?? pane.program;
  return typeof program !== "string" || !manager.test(basename(program));
}

async function snapshot(client, target) {
  const before = await server(client);
  // `ls` has display fields only. Never treat an address as a durable identity.
  const list = target ? [{ address: target }] : (await metadata(client, ["ls", "--json"], "inspect"))?.terminals;
  if (!Array.isArray(list)) throw "inspect";
  const panes = [];
  for (let i = 0; i < list.length; i += 4) {
    client.options.signal.throwIfAborted();
    const batch = list.slice(i, i + 4).filter(p => typeof p?.address === "string" && address.test(p.address));
    panes.push(...await Promise.all(batch.map(p => metadata(client, ["get", p.address], "stale"))));
  }
  const tree = await processes(client);
  const after = await server(client);
  const birth = tree.rows.get(before.pid)?.birth;
  if (!birth || digest(before) !== digest(after)) throw "server";
  tree.protectedPids.add(before.pid);
  const { HC_SOCKET, HC_SESSION } = client.env;
  const owner = digest([before, birth, HC_SOCKET, HC_SESSION]);
  if (target && panes[0]?.address === target && panes[0].state === "finished") throw "ended";
  return panes.filter(p => eligible(p, client, tree)).map(p => {
    const identity = digest([owner, p.address, p.pid, tree.rows.get(p.pid).birth, p.created_ms, p.program_started_ms]);
    return { address: p.address, pane: `${p.address}:${identity.slice(0, 16)}`,
      reference: JSON.stringify({ v: 1, address: p.address, identity }) };
  });
}

async function verify(client, target, reference) {
  const [current] = await snapshot(client, target);
  if (current?.address !== target || current.reference !== reference) throw "stale";
}

const viewers = new Set();
export default host => {
  const retired = new AbortController();
  host.onDispose(() => retired.abort());
  registerNativePluginChannels(host, [{ name: "terminal", async open({ reference, signal, messages, send }) {
    // Never select a terminal using page args, the chat title or a caller-supplied path.
    const finished = new AbortController();
    const stop = AbortSignal.any([signal, retired.signal, finished.signal]);
    let held;
    try {
      if (typeof reference !== "string" || reference.length > 2048) throw "stale";
      let target;
      try { target = JSON.parse(reference)?.address; } catch { throw "stale"; }
      if (typeof target !== "string" || !address.test(target)) throw "stale";
      if (viewers.has(target)) throw "busy";
      viewers.add(target);
      held = target;
      const client = await tools(host.source.root, stop);
      const check = () => verify(client, target, reference);
      await view(client, target, check, { signal: stop, messages, send });
    } catch (reason) {
      if (!stop.aborted) {
        const text = typeof reason === "string" && Object.hasOwn(errors, reason) ? errors[reason] : errors.disconnect;
        await send(Buffer.from(`\x02${text}`)).catch(() => {});
      }
    } finally {
      finished.abort();
      if (held) viewers.delete(held);
    }
  } }]);

  return defineExtension({ name: "plugin.terminal-link", tools: [defineTool({
    name: "terminal_panes", replay: "unsafe", executionMode: "sequential",
    description: "List local live hc pane IDs or ask to link one in Chats. Use the exact pane value from list. Ask which address if unclear. Cannot start programs, read terminal text or send input.",
    parameters: schema.obj({ action: schema.oneOf(["list", "link"]),
      pane: schema.opt(schema.str({ pattern: "^t[a-z0-9]{1,20}:[a-f0-9]{16}$", maxLength: 38 })) }),
    async execute({ action, pane }, api, context) {
      const signal = AbortSignal.any([retired.signal, context.abortSignal].filter(Boolean));
      let selected, client;
      try {
        client = await tools(host.source.root, signal);
        const entries = await snapshot(client, action === "link" ? pane?.split(":")[0] : undefined);
        if (action === "list") return result(JSON.stringify(entries.map(({ pane }) => ({ pane }))));
        selected = entries.find(item => item.pane === pane);
        if (!selected) throw "stale";
        await verify(client, selected.address, selected.reference);
      } catch (reason) {
        signal.throwIfAborted();
        throw new Error(typeof reason === "string" && Object.hasOwn(errors, reason) ? errors[reason] : errors.inspect);
      }
      signal.throwIfAborted();
      const title = `Terminal ${selected.address}`;
      const { id } = await host.call(api, "promi.linkChat", { page: "terminal", reference: selected.reference, title }, context);
      try { await verify(client, selected.address, selected.reference); }
      catch {
        signal.throwIfAborted();
        return result(JSON.stringify({ id, title, warning: "Link saved, but the original pane could not be reverified. It will not follow a replacement." }));
      }
      return result(JSON.stringify({ id, title }));
    },
  })] });
};
