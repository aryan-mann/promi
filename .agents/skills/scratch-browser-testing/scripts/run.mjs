import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const repository = fileURLToPath(new URL("../../../..", import.meta.url));
const args = process.argv.slice(2);
const agentBrowser = args[0] === "--agent-browser";
const [driverPath, chromiumPath, scenarioPath, ...extra] = agentBrowser ? args.slice(1) : args;
const shots = extra.length === 2 && extra[0] === "--screenshots" && !agentBrowser && isAbsolute(extra[1]) ? extra[1] : undefined;
if (driverPath === "--help" && !chromiumPath) {
  console.log("Usage: node .agents/skills/scratch-browser-testing/scripts/run.mjs [--agent-browser] /path/to/driver /path/to/chromium /path/to/scenario.mjs [--screenshots /existing/task/artifacts]");
} else if ((extra.length && !shots) || ![driverPath, chromiumPath, scenarioPath].every(value => value && isAbsolute(value))) {
  console.error("Supply absolute paths to an installed Playwright module (or executable with --agent-browser), a Chromium executable, and a trusted scenario module. See --help.");
  process.exitCode = 2;
} else if (process.env.PROMI_SCRATCH_BROWSER_WORKER !== "1") {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, "promi-browser-"));
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
    cwd: repository, stdio: "inherit",
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, TMPDIR: temp,
      XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
      XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state"), PROMI_SCRATCH_BROWSER_WORKER: "1" },
  });
  const forward = signal => child.kill(signal);
  const interrupt = () => forward("SIGINT"), terminate = () => forward("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    const [code] = await once(child, "exit");
    process.exitCode = code ?? 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    await rm(root, { recursive: true, force: true });
  }
} else {
  const allowedEnvironment = new Set(["PATH", "HOME", "TMPDIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME",
    "XDG_DATA_HOME", "XDG_STATE_HOME", "PROMI_SCRATCH_BROWSER_WORKER", "__CF_USER_TEXT_ENCODING"]);
  if (Object.keys(process.env).some(key => !allowedEnvironment.has(key))) throw new Error("Scratch worker environment is not isolated");
  const root = await realpath(process.env.HOME);
  const temp = await realpath(tmpdir());
  if (dirname(root) !== temp || !root.startsWith(join(temp, "promi-browser-"))) throw new Error("Scratch root not verified");
  const rendererOutput = join(repository, "apps/desktop/out/renderer");
  // Fail before opening the app if any required artifact is missing.
  await Promise.all([driverPath, chromiumPath, scenarioPath, join(rendererOutput, "index.html"),
    join(repository, "packages/core/dist/native-bootstrap.mjs")].map(path => access(path)));
  const { default: scenario } = await import(pathToFileURL(scenarioPath).href);
  if (typeof scenario?.run !== "function" || (scenario.prepare !== undefined && typeof scenario.prepare !== "function")) {
    throw new Error("Scenario must export default { run, prepare? }");
  }
  const local = url => url.hostname === "127.0.0.1" && ["http:", "ws:"].includes(url.protocol);
  const localFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!local(url) || url.protocol !== "http:") throw new Error("Scratch fetch must stay on loopback");
    return localFetch(input, { ...init, redirect: "manual" });
  };
  const chromium = agentBrowser ? undefined : (await import(pathToFileURL(driverPath).href)).chromium;
  const { acceptance } = await import("../../../../packages/core/test/native-mcp-acceptance-support.mjs");
  const { createProductionBrowser, unsupportedLifecycle, unsupportedSupervisor } = await import("../../../../apps/desktop/scripts/lifecycle-browser.mjs");
  let fixture, host, browser, agentInvoke, stage = "prepare";
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("Scratch browser run cancelled"));
  process.once("SIGTERM", cancel);
  process.once("SIGINT", cancel);
  let cleanupScenario;
  const deadline = setTimeout(cancel, 90_000).unref();
  try {
    if (chromium) browser = await chromium.launch({ executablePath: chromiumPath, headless: true, chromiumSandbox: true, timeout: 15_000 });
    stage = "start scratch app";
    fixture = await acceptance(root, { afterOpen: async paths => { cleanupScenario = await scenario.prepare?.({ paths, signal: controller.signal }); } });
    controller.signal.throwIfAborted();
    let origin;
    // Give assets, HTTP and WebSocket the same immutable scratch generation.
    // This single-generation fixture cannot prepare or perform a lifecycle action.
    const build = { id: randomUUID(), rendererOutput };
    const unsupportedReason = "Scratch browser test without lifecycle actions";
    const scratchOwner = { active: () => build, retained: () => [build], connection: () => fixture.app().connection,
      status: () => unsupportedLifecycle(unsupportedReason), inspect: () => unsupportedSupervisor(unsupportedReason) };
    host = createProductionBrowser({ supervisor: scratchOwner, origin: () => origin,
      authorize: async () => true, passwordAuthorized: () => true,
      passwordMiddleware: (_request, _response, next) => next(), unsupportedReason });
    origin = `http://127.0.0.1:${await host.listen({ host: "127.0.0.1", port: 0 })}`;
    stage = "browser scenario";
    const aborted = new Promise((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
    controller.signal.throwIfAborted();
    if (agentBrowser) {
      const sockets = join(root, "sockets");
      await mkdir(sockets, { mode: 0o700 });
      const skill = join(repository, ".agents/skills/agent-browser");
      const flags = ["--config", join(skill, "local.json"), "--session", "promi-scratch", "--executable-path", chromiumPath,
        "--allowed-domains", "127.0.0.1", "--action-policy", join(skill, "interaction-policy.json"),
        "--content-boundaries", "--max-output", "8000", "--idle-timeout", "5m", "--json"];
      const exec = promisify(execFile);
      agentInvoke = async (command, { cleanup = false } = {}) => {
        let stdout, timedOut = false;
        try {
          ({ stdout } = await exec(driverPath, [...flags, ...command], {
            env: { ...process.env, AGENT_BROWSER_SOCKET_DIR: sockets, AGENT_BROWSER_NO_VERSION_CHECK: "1" },
            timeout: 15_000, maxBuffer: 65_536, ...(!cleanup && { signal: controller.signal }),
          }));
        } catch (error) { stdout = error.stdout; timedOut = error.killed === true; }
        let result;
        try { result = JSON.parse(stdout); } catch { /* No structured response. */ }
        if (!result?.success) {
          const reason = String(result?.error ?? "");
          const kind = /policy|denied|not allowed/i.test(reason) ? "action denied"
            : timedOut || /timeout|timed out/i.test(reason) ? "timed out"
              : /disabled/i.test(reason) ? "control disabled"
                : /strict|multiple elements/i.test(reason) ? "ambiguous control"
                  : /not found|not attached|stale/i.test(reason) ? "control not found"
                    : /intercept|obscur|overlay|covered by/i.test(reason) ? "control obscured"
                      : /unknown|unexpected|usage/i.test(reason) ? "unsupported command" : "command failed";
          throw new Error(`Browser ${command[0]}: ${kind}`);
        }
        return result.data;
      };
      await Promise.race([scenario.run({ command: (...command) => agentInvoke(command), origin, faux: fixture.faux, signal: controller.signal }), aborted]);
    } else {
      const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
      const permittedOrigins = new Set([origin]);
      const allowFixtureOrigin = value => {
        const url = new URL(value);
        if (!local(url) || url.protocol !== "http:" || value !== url.origin || !url.port) throw new Error("Expected an exact loopback fixture origin");
        permittedOrigins.add(value);
      };
      await context.route("**/*", route => permittedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
      await context.routeWebSocket("**/*", socket => {
        const url = new URL(socket.url());
        if (url.protocol === "ws:" && permittedOrigins.has(`http://${url.host}`)) socket.connectToServer();
        else socket.close();
      });
      context.setDefaultTimeout(10_000);
      context.setDefaultNavigationTimeout(15_000);
      const page = await context.newPage();
      // Explicit opt-in only. Keep the profile disposable and never forward the parent's environment.
      const output = shots && await mkdtemp(join(await realpath(shots), "screens-"));
      const capture = output && (async name => {
        controller.signal.throwIfAborted();
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw new Error("Use a short screenshot label");
        const url = new URL(page.url());
        if (url.origin !== origin || url.pathname !== "/" || await page.locator('input[type="password"]:visible').count()) {
          throw new Error("Only capture synthetic, non-private chat views");
        }
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const png = await page.screenshot({ animations: "disabled", caret: "hide", type: "png" });
        await writeFile(join(output, `${name}.png`), png, { flag: "wx", mode: 0o600 });
      });
      const createChat = async () => (await fixture.view()).id;
      await Promise.race([scenario.run({ page, origin, allowFixtureOrigin, faux: fixture.faux, signal: controller.signal,
        createChat, capture }), aborted]);
      if (output) console.log(`Screenshots: ${output}`);
    }
    console.log("Scratch browser scenario passed.");
  } catch {
    console.error(`Scratch browser scenario did not finish (${stage}). Report the failing user-visible check from the scenario without printing private protocol data.`);
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
    for (const close of [() => agentInvoke?.(["close"], { cleanup: true }), () => browser?.close(), () => host?.close(), () => fixture?.close(), () => cleanupScenario?.()]) {
      try { await close(); }
      catch { console.error("Scratch browser teardown failed."); process.exitCode = 1; }
    }
  }
}
