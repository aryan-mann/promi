import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync, statSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
const { z } = createRequire(new URL("../../apps/desktop/package.json", import.meta.url))("zod");
const lab = import.meta.dirname;
const cmd = JSON.parse(readFileSync(join(lab, "commands.json")));
const edit = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("link"), pane: z.enum(["Codex", "Echo test"]) }),
  z.strictObject({ kind: z.literal("rename"), id: z.string(), title: z.string().trim().min(1).max(80) }),
  ...["pin", "archive", "restore"].map((kind) => z.strictObject({ kind: z.literal(kind), id: z.string() })),
]);
const frame = z.union([
  z.strictObject({ size: z.tuple([z.int().min(12).max(350), z.int().min(3).max(120)]) }),
  z.strictObject({ input: z.string().max(8192) }),
  z.strictObject({ binary: z.string().max(8192).regex(/^[\x00-\xff]+$/) }),
]);
const getPane = z.object({
  address: z.string().regex(/^t[a-z0-9]+$/),
  pid: z.number(),
  created_ms: z.number(),
  cols: z.number(),
  rows: z.number(),
  cwd: z.string(),
  state: z.string(),
  status: z.object({ state: z.string() }).nullish(),
});
export async function paneTransport(home, start, dispose, fixtureInput) {
  const root = join(home, "hc"),
    cwd = join(root, "workspace");
  mkdirSync(join(cwd, ".codex"), { recursive: true, mode: 0o700 });
  const env = {
    HOME: root,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: root,
    LANG: "en_US.UTF-8",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_RUNTIME_DIR: root,
    HC_SESSION: "lab" + randomUUID().slice(0, 8),
    HC_SOCKET: join(root, "hc.sock"),
  };
  const opts = { cwd, env, stdio: ["ignore", "pipe", "ignore"], timeout: 7000 };
  const hc = (...args) => JSON.parse(execFileSync(cmd.hc, args, opts));
  const all = () => hc("ls", "--all", "--json").terminals;
  if (all().length || !statSync(env.HC_SOCKET).isSocket()) throw Error("Expected a new private core");
  const owner = hc("server", "status", "--json").pid;
  const sameCore = () => statSync(env.HC_SOCKET).isSocket() && hc("server", "status", "--json").pid === owner;
  const viewers = new Set(), connections = new Set();
  const targets = new Map();
  const file = join(home, "links.json");
  writeFileSync(file, "[]", { flag: "wx", mode: 0o600 });
  const links = () => JSON.parse(readFileSync(file));
  const valid = (target) => {
    if (!sameCore()) return false;
    const now = getPane.parse(hc("get", target.address));
    return (
      now.pid === target.pid && now.cwd === cwd && now.created_ms === target.created_ms && now.state === "live"
    );
  };
  async function close() {
    dispose?.();
    for (const c of connections) c.close();
    for (const child of [...viewers]) child.stdin.end();
    await Promise.all([...viewers].map((child) => once(child, "close").catch(() => {})));
    if (!sameCore()) throw Error("Unexpected core identity");
    for (const t of targets.values()) {
      const now = getPane.parse(hc("get", t.address));
      if (now.pid !== t.pid || now.created_ms !== t.created_ms || now.cwd !== cwd)
        throw Error("Unexpected pane identity");
      if (now.state === "live") {
        const children = execFileSync("/bin/ps", ["-axo", "ppid="], opts)
          .toString()
          .trim()
          .split(/\s+/)
          .map(Number);
        if (children.includes(now.pid) || now.status?.state === "working")
          throw Error("Unexpected live child or agent work");
      }
      hc("kill", t.address);
      hc("rm", t.address);
    }
    if (all().length || !sameCore()) throw Error("Unexpected test process");
    execFileSync(cmd.hc, ["server", "stop"], opts);
    console.log("Test viewers, panes and private hc core closed.");
  }
  try {
    const add = (name, label, ...argv) => {
      if (!sameCore()) throw Error("Private terminal core changed");
      const { address } = hc(
        "run",
        "--bg",
        "--label",
        "group=partners",
        "--label",
        "tab=agents",
        "--name",
        name,
        "--cwd",
        cwd,
        "--",
        ...argv,
      );
      const pane = getPane.parse(hc("get", address));
      targets.set(randomUUID(), { ...pane, label });
      console.log("Scratch pane:", label, address, "in", cwd);
    };
    await start({ root, cwd, add, targets, hc, cmd });
  } catch (error) {
    await close();
    throw error;
  }
  const active = new Map();
  function catalog(method, payload) {
    const rows = links();
    if (method === "POST") {
      const action = edit.safeParse(payload);
      if (!action.success) return null;
      const e = action.data;
      if (e.kind === "link") {
        const match = [...targets].find(([, t]) => t.label === e.pane);
        if (!match || !valid(match[1])) return null;
        const [key, target] = match;
        const existing = rows.find((c) => c.key === key);
        if (existing) existing.archived = false;
        else rows.push({
          id: "v:" + randomUUID(),
          key,
          title: target.label,
          provider: "terminal",
          pinned: false,
          archived: false,
        });
      } else {
        const row = rows.find((t) => t.id === e.id);
        if (!row) return null;
        if (e.kind === "rename") row.title = e.title;
        else if (e.kind === "pin") row.pinned = !row.pinned;
        else {
          row.archived = e.kind === "archive";
          if (row.archived) active.get(row.id)?.close();
        }
      }
      writeFileSync(file, JSON.stringify(rows));
    } else if (method !== "GET") return null;
    return {
      chats: rows.map(({ key, ...rest }) => ({ ...rest, pane: targets.get(key)?.label })),
    };
  }
  function attach(id, ws) {
    const target = targets.get(links().find((r) => r.id === id && !r.archived)?.key);
    if (!target || !valid(target)) {
      ws.send("ended");
      void ws.close();
      return;
    }
    let child,
      closed = false,
      readyForInput = false;
    active.get(id)?.close();
    active.set(id, ws);
    connections.add(ws);
    ws.onClose(() => {
      closed = true;
      connections.delete(ws);
      if (active.get(id) === ws) active.delete(id);
      child?.stdin.end();
    });
    ws.onMessage((data) => {
      if (closed || typeof data !== "string" || data.length > 50000) return;
      let event;
      try {
        event = frame.parse(JSON.parse(data));
      } catch {
        void ws.close();
        return;
      }
      if (active.get(id) !== ws) return;
      if (!child) {
        if (!event.size || !valid(target)) return;
        child = spawn(
          cmd.python,
          ["-I", "-B", join(lab, "attach.py"), cmd.hc, target.address, ...event.size.map(String)],
          { cwd, env, stdio: ["pipe", "pipe", "ignore"] },
        );
        viewers.add(child);
        child.stdin.on("error", () => {});
        // hc can report idle before its first-send startup guard has expired.
        // Delay interactive readiness for brand new fixture panes; never retry submissions.
        let first = true;
        let ready;
        child.stdout.on("data", (b) => {
          if (closed) return;
          if (first) {
            first = false;
            ready = setTimeout(
              () => {
                if (!closed) { readyForInput = true; ws.send("ready"); }
              },
              fixtureInput ? Math.max(0, target.created_ms + 5500 - Date.now()) : 0,
            );
          }
          ws.send(b);
        });
        child.once("close", () => {
          clearTimeout(ready);
          viewers.delete(child);
          if (!closed) {
            if (!valid(target)) ws.send("ended");
            void ws.close();
          }
        });
        return;
      }
      if (!event.size) {
        if (!readyForInput || !links().some((r) => r.id === id && !r.archived)) return;
        if (!valid(target)) return ws.close();
        if (fixtureInput && !fixtureInput(target, event.input)) return;
      }
      if (child.stdin.writableLength > 2_000_000) return ws.close();
      child.stdin.write(JSON.stringify(event) + "\n");
    });
  }
  return {
    catalog,
    revoke: () => { for (const [id, ws] of active) { active.delete(id); ws.close(); } },
    attach,
    close,
    links,
    targets,
    valid,
    viewers,
    turn: () => hc("get", [...targets.values()][0].address).turn,
    pane: () => getPane.parse(hc("get", [...targets.values()][0].address)),
  };
}
