// UNRUN proposal: plain Node against an adopted built candidate, credential-free environment.
// Uses actual bootstrap, actual lock/model-storage owners and real temporary filesystem.
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fauxProvider } from "@promi/runtime/models";
import { createAppPaths, claimNativeProfile, openPluginlessNativeApplication } from "../dist/native-bootstrap.mjs";
import { preparePasswordVerifier } from "../../../apps/desktop/scripts/password-auth.mjs";
import { registerRuntimeInstance } from "../../../apps/desktop/scripts/runtime-manifest.mjs";

for (const name of Object.keys(process.env)) {
  if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Use a credential-free test environment");
}
const root = realpathSync(mkdtempSync(join(tmpdir(), "promi-preflight-app-")));
process.env.HOME = root;
process.env.PI_OFFLINE = "1";
let app;
const makePaths = (name, registryOutside = true) => createAppPaths({ env: {
  PROMI_PROFILE_HOME: join(root, name), PROMI_SHARED_AGENTS_DIR: join(root, `${name}-shared`),
  ...(registryOutside ? { PROMI_RUNTIME_REGISTRY_DIR: join(root, `${name}-registry`, "instances") } : {}),
} });
const assertUntouched = paths => {
  assert.equal(existsSync(paths.sharedAgentsDir), false);
  assert.equal(existsSync(paths.runtimeInstancesDir), false);
  assert.equal(existsSync(paths.coreLockDir), false);
  assert.equal(existsSync(join(paths.root, "native-profile.v1.json")), false);
  assert.equal(existsSync(paths.databaseFile), false);
  assert.equal(existsSync(paths.nativeConversationsFile), false);
};
try {
  for (const [index, relative] of [
    "config.json", "agent/auth.json", "agent/models.json", "agent/model-catalogue.v1.json",
    "cache/providers/catalogue.json", "trusted-directories.json", "credentials.age.json",
    "plugins/active/fixture/plugin.json", "password-verifier.json", "runtime/instances/fixture.json",
    "lifecycle/status.json", "pwa-identities/fixture.json",
  ].entries()) {
    const paths = makePaths(`legacy-${index}`), file = join(paths.root, relative);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); chmodSync(paths.root, 0o750);
    writeFileSync(file, "SYNTHETIC_DO_NOT_IMPORT", { mode: 0o600 });
    const before = readFileSync(file), mode = lstatSync(paths.root).mode;
    await assert.rejects(openPluginlessNativeApplication({ paths }), /requires explicit migration/);
    assert.deepEqual(readFileSync(file), before); assert.equal(lstatSync(paths.root).mode, mode);
    assertUntouched(paths);
  }
  for (const kind of ["root", "parent"]) {
    const target = join(root, `${kind}-target`); mkdirSync(target, { mode: 0o755 }); chmodSync(target, 0o755);
    writeFileSync(join(target, "sentinel"), "UNCHANGED"); const mode = lstatSync(target).mode;
    const link = join(root, `${kind}-link`); symlinkSync(target, link);
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: kind === "root" ? link : join(link, "new-profile"),
      PROMI_SHARED_AGENTS_DIR: join(root, `${kind}-shared`), PROMI_RUNTIME_REGISTRY_DIR: join(root, `${kind}-registry`, "instances") } });
    await assert.rejects(openPluginlessNativeApplication({ paths }), /Unsafe native profile path/);
    assert.equal(lstatSync(target).mode, mode); assert.equal(readFileSync(join(target, "sentinel"), "utf8"), "UNCHANGED");
    assert.deepEqual(readdirSync(target), ["sentinel"]); assertUntouched(paths);
  }
  // Actual fresh core startup and marked restart; no readiness substitute or private reader seam.
  const provider = fauxProvider({ tokensPerSecond: 60 }).provider;
  for (const registryOutside of [false, true]) {
    const paths = makePaths(`fresh-${registryOutside}`, registryOutside);
    app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
    assert.equal(lstatSync(paths.root).mode & 0o777, 0o700);
    const marker = readFileSync(join(paths.root, "native-profile.v1.json"));
    assert.equal(lstatSync(join(paths.root, "native-profile.v1.json")).mode & 0o777, 0o600);
    await app.close(); app = undefined;
    app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
    assert.deepEqual(readFileSync(join(paths.root, "native-profile.v1.json")), marker);
    await app.close(); app = undefined;
  }
  // Supported host ordering: native claim FIRST; actual password/runtime launcher writers SECOND.
  // This is not a bypass allowing a verifier on an already populated unmarked profile.
  const paths = makePaths("native-launcher", false);
  const lock = claimNativeProfile(paths); lock.release();
  preparePasswordVerifier({ PROMI_PROFILE_HOME: paths.root, PROMI_PASSWORD: "synthetic-test-only" });
  const verifier = readFileSync(join(paths.root, "password-verifier.json"));
  const registration = registerRuntimeInstance({ repositoryRoot: root, mode: "production", surface: "web", env: {
    PROMI_PROFILE_HOME: paths.root,
  }, exposure: "local", launchCommand: "synthetic-test-only" });
  const manifest = readFileSync(registration.manifestPath);
  app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
  assert.deepEqual(readFileSync(join(paths.root, "password-verifier.json")), verifier);
  assert.deepEqual(readFileSync(registration.manifestPath), manifest);
  await app.close(); app = undefined;
  app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
  await app.close(); app = undefined;
} finally {
  await app?.close(); rmSync(root, { recursive: true, force: true });
}
