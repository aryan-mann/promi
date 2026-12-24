// Opt-in end-to-end check of a trusted local ZIP. Runs two plain Node cores, no GUI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { claimDesktopProfile } from "./desktop-profile.mjs";
import { macAssets } from "./mac-update.mjs";
import { verifyElectronLegalResources, verifyElectronRuntimeResources } from "./package-legal.mjs";

if (process.platform !== "darwin") throw new Error("This check requires a Mac.");
const desktop = resolve(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
const assets = macAssets(version, process.arch);
const archive = resolve(process.argv[2] ?? join(desktop, "dist/preview", assets.zip));

if (process.argv[2] === "--probe") await checkDesktop();
else test("Mac update includes a working core and keeps a local plugin and its data", async () => {
  const root = mkdtempSync("/private/tmp/promi-update-");
  try {
    const feed = JSON.parse(readFileSync(join(dirname(archive), assets.feed), "utf8"));
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    assert.equal(feed.currentRelease, version);
    const target = feed.releases.find(entry => entry.version === version).updateTo;
    assert.equal(target.url, assets.zipUrl);
    assert.equal(target.size, statSync(archive).size);
    assert.equal(target.sha256, hash.digest("hex"));
    execFileSync("/usr/bin/ditto", ["-x", "-k", archive, root]);
    const app = join(root, "Promi.app");
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    const resources = join(app, "Contents/Resources");
    verifyElectronLegalResources(resources);
    verifyElectronRuntimeResources(resources);

    // Fresh processes ensure module caching cannot hide missing packaged files.
    const before = process.argv[3] ? resolve(process.argv[3]) : resolve(desktop, "../../packages/core/dist");
    for (const [stage, dir] of [["create", before], ["read", join(resources, "core/dist")]]) {
      execFileSync(process.execPath, [import.meta.filename, "--probe", stage, dir], {
        cwd: root, stdio: ["pipe", "inherit", "inherit"], timeout: 45_000,
        env: {
          HOME: root, TMPDIR: "/private/tmp", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", PI_OFFLINE: "1",
          PROMI_SHARED_AGENTS_DIR: join(root, "shared"),
          PROMI_MAIN_CHAT_GREETING: "0",
        },
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function checkDesktop() {
  const home = process.env.HOME;
  assert.ok(home?.startsWith("/private/tmp/promi-update-") && home === process.cwd());
  const userData = join(home, "Application Support", "Promi");
  const legacy = join(home, ".promi");
  const create = process.argv[3] === "create";
  const core = process.argv[4];
  if (create) {
    mkdirSync(legacy, { mode: 0o700 });
    writeFileSync(join(legacy, "notes.txt"), "Older profile");
  }
  const lease = await claimDesktopProfile(userData, core);
  try {
    assert.equal(process.env.PROMI_PROFILE_HOME, join(userData, "profile"));
    await checkPlugin(core, create);
  } finally {
    lease.release();
  }
  // A user-selected, incompatible profile must fail closed, never fall back.
  process.env.PROMI_PROFILE_HOME = legacy;
  await assert.rejects(claimDesktopProfile(userData, core), /unmarked profile/);
  assert.deepEqual(readdirSync(legacy), ["notes.txt"]);
  assert.equal(readFileSync(join(legacy, "notes.txt"), "utf8"), "Older profile");
}

async function checkPlugin(core, create) {
  if (!create) {
    const requireCore = createRequire(join(core, "native-bootstrap.mjs"));
    const requireAdapter = createRequire(requireCore.resolve("pi-mcp-adapter/config"));
    const { checkSync } = requireAdapter("recheck");
    const limits = { attackTimeout: 50, incubationTimeout: 50, timeout: 250 };
    assert.equal(checkSync("weather", "i", limits).status, "safe");
    assert.equal(checkSync("(a+)+$", "i", limits).status, "vulnerable");
  }
  const { openNativeApplication, createAppPaths } = await import(pathToFileURL(join(core, "native-bootstrap.mjs")));
  const { updatePlugin } = await import(pathToFileURL(join(core, "client.mjs")));
  const paths = createAppPaths();
  const plugin = join(paths.managedPluginsDir, "active", "travel-notes");
  const manifest = JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "travel-notes",
    description: "A travel notebook", extensions: { "com.promi": { defaultEnabled: false } },
  });
  const data = join(paths.stateDir, "travel-notes.txt");
  const skill = join(plugin, "skills/travel-notes/SKILL.md");
  const content = "---\nname: travel-notes\ndescription: Save travel notes\n---\nUse the travel notebook.";
  if (create) {
    const first = await openNativeApplication({ paths });
    await first.close();
    mkdirSync(dirname(skill), { recursive: true });
    writeFileSync(skill, content);
    writeFileSync(join(plugin, "plugin.json"), manifest);
    writeFileSync(data, "Kyoto");
  }
  const app = await openNativeApplication({ paths });
  try {
    const installed = () => app.service.pluginStates().find(p => p.id === "travel-notes");
    for (let n = 0; n < 100 && !installed(); n++) await delay(50);
    assert.equal(installed()?.source, "Built by you");
    if (create) await updatePlugin(app.connection, "travel-notes", { preference: "enabled" });
    for (let n = 0; n < 100 && !installed()?.enabled; n++) await delay(50);
    assert.equal(installed()?.enabled, true);
    assert.equal(readFileSync(join(plugin, "plugin.json"), "utf8"), manifest);
    assert.equal(readFileSync(skill, "utf8"), content);
    assert.equal(readFileSync(data, "utf8"), "Kyoto");
  } finally {
    await app.close();
  }
}
