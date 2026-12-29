// Standalone lab, not a Promi browser host. The foreground Serve route belongs to this process only.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createDemo } from "./http.mjs";
import { previewLab } from "../host.mjs";
const [port, bin] = process.argv.slice(2);
const base = realpathSync(process.cwd());
if (
  !/^\/private\/tmp\/vchat\.[a-zA-Z0-9]+$/.test(base) ||
  process.env.HOME !== join(base, "home") ||
  !/^\d{4,5}$/.test(port) ||
  +port > 65535
)
  throw Error("Need a private demo root and dedicated port");
const query = (...args) =>
  JSON.parse(execFileSync(bin, [...args, "--json"], { timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }));
const ts = query("status");
const owner = ts.User?.[ts.Self?.UserID]?.LoginName;
const dns = ts.Self?.DNSName?.replace(/\.$/, "");
if (!owner || ts.Self.Tags?.length || ts.BackendState !== "Running" || !dns?.endsWith(".ts.net"))
  throw Error("No untagged owner");
const origin = `https://${dns}:${port}`;
const free = () => {
  const state = query("serve", "status");
  return [state,...Object.values(state.Foreground??{})].every(s=>!s.TCP?.[port]&&![...Object.keys(s.Web??{}),...Object.keys(s.AllowFunnel??{})].some(k=>k.endsWith(":"+port)));
};
if (!free()) throw Error("Reserved port");
const home = mkdtempSync(join(base, "preview-"));
const lab = await previewLab(home);
const app = createDemo({ owner, origin: () => origin, lab });
let route,
  closing = false;
const duration = 4 * 60 * 60 * 1000;
const expiry = setTimeout(() => {
  void stop();
}, duration);
async function stop() {
  if (closing) return;
  closing = true;
  clearTimeout(expiry);
  if (route?.pid && route.exitCode === null && route.signalCode === null) {
    const done = once(route, "exit");
    route.kill("SIGINT");
    await done;
  }
  app.close();
  try {
    await lab.close();
    rmSync(home, { recursive: true, force: true });
    console.log("Preview closed.");
  } catch {
    console.error("Check isolated cleanup.");
    process.exitCode = 1;
  }
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, () => void stop());
try {
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  if (!free()) throw Error("Port changed");
  route = spawn(bin, ["serve", `--https=${port}`, `http://127.0.0.1:${app.server.address().port}`], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  route.stdout.on("data", (b) => {
    if (b.toString().includes("https://"))
      console.log("Preview route:", origin, "expires", new Date(Date.now() + duration).toISOString());
  });
  route.stderr.on("data", () => {});
  route.on("error", () => {
    console.error("Could not start the scoped route");
    void stop();
  });
  route.once("exit", (code) => {
    if (!closing) {
      console.log("Route exited", code); process.exitCode=1;
      void stop();
    }
  });
} catch {
  console.error("Preview startup failed");
  await stop();
  process.exitCode = 1;
}
