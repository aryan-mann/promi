import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nativeDistributionAssets } from "../../../apps/desktop/scripts/native-distribution-assets.mjs";
// @ts-expect-error Repository plain-Node packaging helper has no declaration file.
import { requiredAssets, requireAsset } from "../../../scripts/package-cli-assembly.mjs";
// @ts-expect-error Repository plain-Node Electron packaging helper has no declaration file.
import { verifyElectronRuntimeResources } from "../../../apps/desktop/scripts/package-legal.mjs";

// UNRUN. Scratch filesystem only, no application imports or launch.
const roots: string[] = [];
// Genuine archive parser/writer from its existing Desktop toolchain owner.
// These are scratch resource fixtures, not an Electron app or launch.
const asar = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url))("@electron/asar") as {
  createPackage(source: string, destination: string): Promise<unknown>;
  extractFile(archive: string, path: string): Buffer;
};
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
it("requires the desktop native feature assets, and Main Chat needs no separate entry", () => {
  expect(nativeDistributionAssets).not.toContain("native-main-chat.mjs");
  expect(nativeDistributionAssets).toContain("native-electron.mjs");
  expect(nativeDistributionAssets.some(name => name.startsWith("extensions/"))).toBe(false);
});

describe("native required compiled resources", () => {
  it.each(nativeDistributionAssets)("requires %s for both CLI and Electron", async name => {
    const asset = `packages/core/dist/${name}`;
    expect(requiredAssets).toContain(asset);
    const root = mkdtempSync(join(tmpdir(), "native-required-asset-")); roots.push(root);
    const electron = join(root, "electron");
    for (const required of requiredAssets.filter((path: string) => path.startsWith("packages/core/dist/"))) {
      const target = join(electron, required.slice("packages/".length));
      mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, "compiled fixture\n");
    }
    const archiveSource = join(root, "archive-source"); mkdirSync(archiveSource);
    writeFileSync(join(archiveSource, "package.json"), JSON.stringify({ name: "synthetic-native-resource-fixture", version: "1.0.0" }));
    const archive = join(electron, "app.asar"), writing = await asar.createPackage(archiveSource, archive);
    if (writing instanceof Writable) await finished(writing);
    expect(JSON.parse(asar.extractFile(archive, "package.json").toString("utf8")).name).toBe("synthetic-native-resource-fixture");
    expect(() => verifyElectronRuntimeResources(electron)).not.toThrow();
    rmSync(join(electron, asset.slice("packages/".length)));
    expect(() => verifyElectronRuntimeResources(electron)).toThrow(/Missing required package asset/);
    expect(() => requireAsset(root, asset)).toThrow(/Missing required package asset/);
  });
});
