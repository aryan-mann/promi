import { describe, expect, it } from "vitest";

// The release entry point stays plain Node so `pnpm release` needs no build step.
// @ts-expect-error There is intentionally no TypeScript declaration for this repository script.
import * as releaseScript from "../../../../scripts/release.mjs";

interface ReleaseAsset {
  name: string;
  digest?: string;
}

type AssetPlan =
  | { kind: "build" }
  | { kind: "verify"; archive: ReleaseAsset; checksum: ReleaseAsset }
  | { kind: "repair-checksum"; archive: ReleaseAsset }
  | { kind: "verify-checksum"; checksum: ReleaseAsset };

const releaseTag = releaseScript.releaseTag as (version: string) => string;
const releaseAssetNames = releaseScript.releaseAssetNames as (
  platform: string,
  architecture: string,
) => { archiveName: string; checksumName: string };
const electronReleaseAssetNames = releaseScript.electronReleaseAssetNames as (
  version: string,
  architecture: string,
) => { archiveName: string; checksumName: string };
const releaseAssetPlan = releaseScript.releaseAssetPlan as (
  assets: readonly ReleaseAsset[],
  archiveName: string,
  checksumName: string,
) => AssetPlan;

describe("native release script", () => {
  it("derives the release tag from package.json-compatible versions", () => {
    expect(releaseTag("0.1.0")).toBe("v0.1.0");
    expect(releaseTag("1.2.3-beta.1")).toBe("v1.2.3-beta.1");
    for (const version of ["latest", "1.2.3-..", "1.2.3-", "1.2.3/../../escape", "1.2.3?x=y"]) {
      expect(() => releaseTag(version)).toThrow(/not releasable/);
      expect(() => electronReleaseAssetNames(version, "arm64")).toThrow(/not releasable/);
    }
  });

  it("uses the package archive names produced for supported native platforms", () => {
    expect(releaseAssetNames("darwin", "arm64")).toEqual({
      archiveName: "promi-darwin-arm64.tar.gz",
      checksumName: "promi-darwin-arm64.tar.gz.sha256",
    });
    expect(releaseAssetNames("linux", "x64")).toEqual({
      archiveName: "promi-linux-x64.tar.gz",
      checksumName: "promi-linux-x64.tar.gz.sha256",
    });
    expect(electronReleaseAssetNames("0.1.0", "arm64")).toEqual({
      archiveName: "Promi-0.1.0-arm64.dmg",
      checksumName: "Promi-0.1.0-arm64.dmg.sha256",
    });
    expect(() => releaseAssetNames("win32", "x64")).toThrow(/do not support/);
  });

  it("makes repeated and partial publication states explicit", () => {
    const archive = { name: "promi-darwin-arm64.tar.gz", digest: "sha256:abc" };
    const checksum = { name: "promi-darwin-arm64.tar.gz.sha256" };

    expect(releaseAssetPlan([], archive.name, checksum.name)).toEqual({ kind: "build" });
    expect(releaseAssetPlan([archive], archive.name, checksum.name)).toEqual({
      kind: "repair-checksum",
      archive,
    });
    expect(releaseAssetPlan([checksum], archive.name, checksum.name)).toEqual({
      kind: "verify-checksum",
      checksum,
    });
    expect(releaseAssetPlan([archive, checksum], archive.name, checksum.name)).toEqual({
      kind: "verify",
      archive,
      checksum,
    });
    expect(() => releaseAssetPlan([archive, archive], archive.name, checksum.name))
      .toThrow(/duplicate/);
  });
});
