export const repository: string;
export const releases: string;
export function macAssets(version: string, arch: string): {
  dmg: string; zip: string; feed: string; feedUrl: string; zipUrl: string; releaseUrl: string;
};
export function macFeed(version: string, arch: string, sha256: string, size: number): {
  currentRelease: string;
  releases: { version: string; updateTo: {
    version: string; name: string; url: string; sha256: string; size: number; pub_date: string;
  } }[];
};
