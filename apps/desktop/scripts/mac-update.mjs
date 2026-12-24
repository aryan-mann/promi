// Shared by the Electron main process and the native release builder.
export const repository = "aryan-mann/promi";
export const releases = `https://github.com/${repository}/releases`;

export function macAssets(version, arch) {
  if (!/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/u.test(version)) {
    throw new Error("Expected a stable Promi version.");
  }
  if (arch !== "arm64" && arch !== "x64") throw new Error("Unsupported Mac architecture.");
  const base = `Promi-${version}-${arch}`;
  const feed = `releases-darwin-${arch}.json`;
  const download = `${releases}/download/v${version}`;
  return {
    dmg: `${base}.dmg`, zip: `${base}.zip`, feed,
    feedUrl: `${download}/${feed}`, zipUrl: `${download}/${base}.zip`,
    releaseUrl: `${releases}/tag/v${version}`,
  };
}

export function macFeed(version, arch, sha256, size) {
  const { zipUrl } = macAssets(version, arch);
  if (!/^[0-9a-f]{64}$/u.test(sha256) || !Number.isSafeInteger(size) || size <= 0) {
    throw new Error("The update archive needs a SHA-256 digest and byte length.");
  }
  return {
    currentRelease: version,
    releases: [{
      version,
      updateTo: { version, name: `Promi ${version}`, url: zipUrl, sha256, size, pub_date: new Date().toISOString() },
    }],
  };
}
